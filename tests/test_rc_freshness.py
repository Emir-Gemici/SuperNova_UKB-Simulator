"""Exercise the production serial reader with a clock and serial stream local to the test."""

import json
import queue
import sys
import threading
import unittest
from pathlib import Path
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from unittest.mock import patch

import imu_web


class EndOfStream(BaseException):
    """Stop the reader without triggering its hardware reconnect loop."""


class TestRcFreshness(unittest.TestCase):
    def test_wifi_socket_waits_for_a_valid_frame_after_each_connect(self):
        stream = imu_web._TcpGcsStream("127.0.0.1", 14550)
        frame = b"GCS R:1 P:2 S:9 A:0 M:0 FS:0 LC:0 TH:0 CH:0,0,0,0,0,0,0,0"
        replies = iter([b"", b"RELAY ok=1", frame, OSError("peer closed"), b"", EndOfStream()])
        samples = []

        def read():
            samples.append(imu_web._snapshot_unlocked())
            item = next(replies)
            if isinstance(item, BaseException):
                raise item
            return item

        with (
            patch.object(imu_web, "_open_gcs_stream", return_value=(stream, "WIFI 127.0.0.1:14550")),
            patch.object(stream, "readline", side_effect=read),
            patch.object(imu_web.time, "sleep", return_value=None),
            patch.dict(imu_web.state, connected=True, hz=20.0, seq=0),
            patch.object(imu_web, "raw_roll_buf", []),
            patch.object(imu_web, "raw_pitch_buf", []),
            patch.object(imu_web, "minmax_initialized", False),
            self.assertRaises(EndOfStream),
        ):
            imu_web.serial_reader_loop()

        self.assertEqual([s["connected"] for s in samples], [False, False, False, True, False, False])
        self.assertEqual([s["seq"] for s in samples], [0, 0, 0, 1, 1, 1])
        self.assertEqual(samples[0]["hz"], 0.0)

    def test_imu_only_packets_expire_rc_and_next_rc_restores_it(self):
        rc = b"GCS R:1 P:2 S:0 A:1 M:0 FS:0 LC:0 TH:1 CH:512,-256,256,0,-1024,0,1024,0"
        imu = b"Roll: 3, Pitch: 4"
        frames = iter([(0, rc), (0.1, imu), (0.74, imu), (0.76, imu), (2.0, imu),
                       (2.1, rc), (3.0, b"")])
        clock = 0
        snapshots = []

        class SerialStream:
            def open(self):
                pass

            def close(self):
                pass

            def readline(self):
                nonlocal clock
                snapshots.append(imu_web._snapshot_unlocked())
                try:
                    clock, frame = next(frames)
                except StopIteration:
                    raise EndOfStream from None
                return frame

        with (
            patch.object(imu_web.serial, "Serial", return_value=SerialStream()),
            patch.object(imu_web.time, "monotonic", side_effect=lambda: clock),
            patch.dict(imu_web.state, seq=0, has_rc=False),
            patch.object(imu_web, "raw_roll_buf", []),
            patch.object(imu_web, "raw_pitch_buf", []),
            patch.object(imu_web, "minmax_initialized", False),
            self.assertRaises(EndOfStream),
        ):
            imu_web.serial_reader_loop()
        self.assertEqual([s["has_rc"] for s in snapshots],
                         [False, True, True, True, False, False, True, False])
        self.assertTrue(snapshots[5]["connected"])
        self.assertEqual(snapshots[5]["seq"], 5)
        self.assertEqual(snapshots[5]["roll"], 3.0)
        self.assertEqual(snapshots[6]["ch"][2], 256)

    def test_http_save_uses_firmware_ack_and_preserves_calibrated_channels(self):
        frames = queue.Queue()
        commands = []
        packet = b"GCS R:1 P:2 S:9 A:0 M:0 FS:0 LC:0 TH:0 CH:390,-283,-1024,0,-1024,0,-1024,0 RC:"

        class Receiver:
            def open(self):
                frames.put(packet + b"1,0")

            def close(self):
                pass

            def readline(self):
                try:
                    frame = frames.get(timeout=0.02)
                except queue.Empty:
                    return b""
                if frame is None:
                    raise EndOfStream
                return frame

            def write(self, command):
                commands.append(command)
                frames.put(b"RC_CAL_SAVE_ACK:1")
                frames.put(packet + b"0,1")

        def read_serial():
            try:
                imu_web.serial_reader_loop()
            except EndOfStream:
                pass

        with patch.object(imu_web.serial, "Serial", return_value=Receiver()), patch.dict(imu_web.state), \
                imu_web.ReusableThreadingHTTPServer(("127.0.0.1", 0), imu_web.ImuHandler) as http:
            reader = threading.Thread(target=read_serial)
            server = threading.Thread(target=http.serve_forever)
            reader.start()
            server.start()
            base = "http://127.0.0.1:" + str(http.server_port)
            try:
                for _ in range(100):
                    with urlopen(base + "/data", timeout=2) as res:
                        if json.load(res)["rc_cal_active"]:
                            break
                with urlopen(Request(base + "/rc_cal_save", data=b""), timeout=3) as res:
                    self.assertEqual(res.headers["X-RC-Calibration"], "confirmed")
                    self.assertEqual(len(json.load(res)), 28)
                for _ in range(100):
                    with urlopen(base + "/data", timeout=2) as res:
                        sample = json.load(res)
                    if sample["rc_cal_saved"]:
                        break
                self.assertTrue(sample["rc_cal_saved"])
                self.assertEqual(sample["ch"][:3], [390, -283, -1024])
                self.assertEqual(commands, [b"RC_CAL_SAVE\n"])
            finally:
                frames.put(None)
                reader.join(3)
                http.shutdown()
                server.join(3)

    def test_only_matching_serial_ack_resolves_save(self):
        for bit, expected in [(0, "rejected"), (1, "confirmed")]:
            sent = threading.Event()

            def firmware():
                with imu_web.rc_command_cv:
                    imu_web.rc_command_cv.wait_for(lambda: imu_web.rc_command is not None, 0.5)
                    imu_web.rc_command["sent"] = True
                imu_web.handle_rc_ack("RC_CAL_START_ACK:1")
                self.assertFalse(imu_web.handle_rc_ack("Roll: 0, Pitch: 1"))
                imu_web.handle_rc_ack(f"RC_CAL_SAVE_ACK:{bit}")
                sent.set()

            with patch.dict(imu_web.state, connected=True, has_rc=True, rc_cal_active=True,
                            armed=False, lost_comms=False, failsafe=False):
                worker = threading.Thread(target=firmware)
                worker.start()
                self.assertEqual(imu_web.request_rc_command("RC_CAL_SAVE"), expected)
                worker.join()
                self.assertTrue(sent.is_set())

    def test_offline_and_timeout_never_confirm_save(self):
        with patch.dict(imu_web.state, connected=False):
            self.assertEqual(imu_web.request_rc_command("RC_CAL_SAVE"), "offline")
        with patch.dict(imu_web.state, connected=True, has_rc=True, rc_cal_active=True,
                        armed=False, lost_comms=False, failsafe=False):
            self.assertEqual(imu_web.request_rc_command("RC_CAL_SAVE", 0.01), "timeout")
            self.assertIsNone(imu_web.rc_command)

    def test_reconnect_drains_stale_tx_commands_and_resets_minmax(self):
        written = []
        opens = 0
        second_reads = 0
        rc = b"GCS R:1 P:2 S:9 A:0 M:0 FS:0 LC:0 TH:0 CH:200,-200,-1024,0,-1024,0,-1024,0"

        class FlakySerial:
            def open(self):
                nonlocal opens
                opens += 1

            def close(self):
                pass

            def write(self, data):
                written.append(data)

            def flush(self):
                pass

            def readline(self):
                nonlocal second_reads
                if opens == 1:
                    imu_web.tx_queue.put(b"CAL_LEVEL\n")
                    raise OSError("usb unplugged")
                second_reads += 1
                if second_reads == 1:
                    return rc
                raise EndOfStream

        snapshot = {}
        with (
            patch.object(imu_web.serial, "Serial", return_value=FlakySerial()),
            patch.object(imu_web.time, "sleep", return_value=None),
            patch.dict(imu_web.state, connected=False, has_rc=False,
                       ch_min=[999] * 8, ch_max=[2001] * 8),
            patch.object(imu_web, "minmax_initialized", True),
        ):
            imu_web._drain_tx_queue()
            imu_web.tx_queue.put(b"RESET_IMU_ALL\n")
            with self.assertRaises(EndOfStream):
                imu_web.serial_reader_loop()
            snapshot = imu_web._snapshot_unlocked()
        self.assertEqual(snapshot["ch_min"], snapshot["pwm"])
        self.assertEqual(snapshot["ch_max"], snapshot["pwm"])
        self.assertNotEqual(snapshot["ch_min"], [999] * 8)
        self.assertEqual(written, [])
        self.assertTrue(imu_web.tx_queue.empty())


if __name__ == "__main__":
    unittest.main()
