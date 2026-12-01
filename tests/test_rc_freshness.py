"""Exercise the production serial reader with a clock and serial stream local to the test."""

import unittest
from unittest.mock import patch

import imu_web


class EndOfStream(BaseException):
    """Stop the reader without triggering its hardware reconnect loop."""


class TestRcFreshness(unittest.TestCase):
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
