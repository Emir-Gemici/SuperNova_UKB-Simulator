from collections import deque
import math
import queue
import re
import sys
import threading
import time
import tkinter as tk
import serial

PORT = sys.argv[1] if len(sys.argv) > 1 else "COM7"
BAUD = 500000
PATTERN = re.compile(r"Roll:\s*([-+]?\d+(?:\.\d+)?),\s*Pitch:\s*([-+]?\d+(?:\.\d+)?)")
MAX_SAMPLES = 150


class ImuViewerApp:
    """Live desktop artificial horizon and scrolling Roll/Pitch chart for PlainFlightController."""

    def __init__(self, root: tk.Tk, port: str, baud: int) -> None:
        self.root = root
        self.port = port
        self.baud = baud
        self.sample_queue: queue.Queue[tuple[str, object]] = queue.Queue()
        self.stop_event = threading.Event()
        self.ser = None

        self.roll = 0.0
        self.pitch = 0.0
        self.roll_history: deque[float] = deque(maxlen=MAX_SAMPLES)
        self.pitch_history: deque[float] = deque(maxlen=MAX_SAMPLES)
        self.rx_times: deque[float] = deque(maxlen=30)
        self.status_text = f"Baglaniyor: {self.port}..."
        self.status_color = "#fbbf24"

        self._build_ui()
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)

        self.worker = threading.Thread(target=self._serial_loop, daemon=True)
        self.worker.start()
        self.root.after(30, self._poll_queue)

    def _build_ui(self) -> None:
        self.root.title("PlainFlightController - Canli IMU / Yapay Ufuk")
        self.root.geometry("1000x500")
        self.root.resizable(False, False)
        self.root.configure(bg="#0f172a")

        top = tk.Frame(self.root, bg="#1e293b", height=74)
        top.pack(fill=tk.X, padx=14, pady=(12, 8))
        top.pack_propagate(False)

        self.roll_lbl = tk.Label(
            top,
            text="ROLL:  0.00°",
            font=("Consolas", 20, "bold"),
            fg="#38bdf8",
            bg="#1e293b",
        )
        self.roll_lbl.pack(side=tk.LEFT, padx=(20, 30))

        self.pitch_lbl = tk.Label(
            top,
            text="PITCH:  0.00°",
            font=("Consolas", 20, "bold"),
            fg="#fbbf24",
            bg="#1e293b",
        )
        self.pitch_lbl.pack(side=tk.LEFT, padx=(0, 30))

        self.rate_lbl = tk.Label(
            top,
            text="Hiz: 0.0 Hz",
            font=("Consolas", 14, "bold"),
            fg="#cbd5e1",
            bg="#1e293b",
        )
        self.rate_lbl.pack(side=tk.LEFT, padx=(0, 20))

        self.status_lbl = tk.Label(
            top,
            text=self.status_text,
            font=("Segoe UI", 11, "bold"),
            fg=self.status_color,
            bg="#1e293b",
        )
        self.status_lbl.pack(side=tk.RIGHT, padx=20)

        body = tk.Frame(self.root, bg="#0f172a")
        body.pack(fill=tk.BOTH, expand=True, padx=14, pady=(0, 12))

        self.horizon_canvas = tk.Canvas(
            body, width=440, height=380, bg="#0b1220", highlightthickness=1, highlightbackground="#334155"
        )
        self.horizon_canvas.pack(side=tk.LEFT, padx=(0, 12))

        self.chart_canvas = tk.Canvas(
            body, width=500, height=380, bg="#0b1220", highlightthickness=1, highlightbackground="#334155"
        )
        self.chart_canvas.pack(side=tk.RIGHT)

        self._draw_horizon()
        self._draw_chart()

    def _serial_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                s = serial.Serial(baudrate=self.baud, timeout=0.25)
                s.port = self.port
                s.rts = False
                s.dtr = True
                s.open()
                self.ser = s
                self.sample_queue.put(("status", (f"Bagli ({self.port} @ {self.baud})", "#4ade80")))

                while not self.stop_event.is_set():
                    raw = s.readline()
                    if not raw:
                        continue
                    line = raw.decode("utf-8", errors="replace").strip()
                    match = PATTERN.search(line)
                    if match:
                        roll = float(match.group(1))
                        pitch = float(match.group(2))
                        self.sample_queue.put(("imu", (roll, pitch, time.time())))
            except Exception as exc:
                self.sample_queue.put(("status", (f"Port bekleniyor ({exc.__class__.__name__})", "#f87171")))
                time.sleep(1.0)
            finally:
                if self.ser is not None:
                    try:
                        self.ser.close()
                    except Exception:
                        pass
                    self.ser = None

    def _poll_queue(self) -> None:
        updated = False
        while not self.sample_queue.empty():
            kind, payload = self.sample_queue.get_nowait()
            if kind == "status":
                text, color = payload  # type: ignore[misc]
                self.status_lbl.configure(text=text, fg=color)
            elif kind == "imu":
                roll, pitch, ts = payload  # type: ignore[misc]
                self.roll = roll
                self.pitch = pitch
                self.roll_history.append(roll)
                self.pitch_history.append(pitch)
                self.rx_times.append(ts)
                updated = True

        if updated:
            self.roll_lbl.configure(text=f"ROLL: {self.roll:+6.2f}°")
            self.pitch_lbl.configure(text=f"PITCH: {self.pitch:+6.2f}°")
            hz = 0.0
            if len(self.rx_times) >= 2:
                span = self.rx_times[-1] - self.rx_times[0]
                if span > 0:
                    hz = (len(self.rx_times) - 1) / span
            self.rate_lbl.configure(text=f"Hiz: {hz:4.1f} Hz")
            self._draw_horizon()
            self._draw_chart()

        if not self.stop_event.is_set():
            self.root.after(30, self._poll_queue)

    @staticmethod
    def _rot(cx: float, cy: float, lx: float, ly: float, cos_a: float, sin_a: float) -> tuple[float, float]:
        return (cx + lx * cos_a - ly * sin_a, cy + lx * sin_a + ly * cos_a)

    def _draw_horizon(self) -> None:
        c = self.horizon_canvas
        c.delete("all")
        w, h = 440, 380
        cx, cy = w / 2.0, h / 2.0

        rad = math.radians(-self.roll)
        cos_a = math.cos(rad)
        sin_a = math.sin(rad)
        pitch_px = max(-140.0, min(140.0, self.pitch * 2.5))

        sky_local = [(-700, -700), (700, -700), (700, pitch_px), (-700, pitch_px)]
        ground_local = [(-700, pitch_px), (700, pitch_px), (700, 700), (-700, 700)]

        sky_pts = [coord for lx, ly in sky_local for coord in self._rot(cx, cy, lx, ly, cos_a, sin_a)]
        ground_pts = [coord for lx, ly in ground_local for coord in self._rot(cx, cy, lx, ly, cos_a, sin_a)]

        c.create_polygon(sky_pts, fill="#1e6091", outline="")
        c.create_polygon(ground_pts, fill="#8c5a2b", outline="")

        # Horizon line
        hx1, hy1 = self._rot(cx, cy, -500, pitch_px, cos_a, sin_a)
        hx2, hy2 = self._rot(cx, cy, 500, pitch_px, cos_a, sin_a)
        c.create_line(hx1, hy1, hx2, hy2, fill="#ffffff", width=2)

        # Pitch ladder (-30 to +30 deg)
        for deg in (-30, -20, -10, 10, 20, 30):
            ly = pitch_px - deg * 2.5
            half_w = 42 if deg % 20 == 0 else 26
            x1, y1 = self._rot(cx, cy, -half_w, ly, cos_a, sin_a)
            x2, y2 = self._rot(cx, cy, half_w, ly, cos_a, sin_a)
            c.create_line(x1, y1, x2, y2, fill="#e2e8f0", width=2)
            tx, ty = self._rot(cx, cy, half_w + 18, ly, cos_a, sin_a)
            c.create_text(tx, ty, text=f"{deg:+d}", fill="#f8fafc", font=("Consolas", 9, "bold"))

        # Roll bank arc and rotating pointer
        arc_r = 152
        c.create_arc(
            cx - arc_r,
            cy - arc_r,
            cx + arc_r,
            cy + arc_r,
            start=30,
            extent=120,
            style=tk.ARC,
            outline="#e2e8f0",
            width=2,
        )
        for bank_deg in (-60, -45, -30, -15, 0, 15, 30, 45, 60):
            a = math.radians(-90 + bank_deg)
            tick_len = 12 if bank_deg in (-45, 0, 45) else 7
            x1 = cx + (arc_r - tick_len) * math.cos(a)
            y1 = cy + (arc_r - tick_len) * math.sin(a)
            x2 = cx + arc_r * math.cos(a)
            y2 = cy + arc_r * math.sin(a)
            c.create_line(x1, y1, x2, y2, fill="#f8fafc", width=2)

        # Rotating bank pointer triangle along arc
        px, py = self._rot(cx, cy, 0, -(arc_r - 14), cos_a, sin_a)
        plx, ply = self._rot(cx, cy, -7, -(arc_r - 25), cos_a, sin_a)
        prx, pry = self._rot(cx, cy, 7, -(arc_r - 25), cos_a, sin_a)
        c.create_polygon(px, py, plx, ply, prx, pry, fill="#facc15", outline="#0f172a")

        # Fixed center aircraft symbol
        c.create_line(cx - 58, cy, cx - 18, cy, fill="#facc15", width=4)
        c.create_line(cx - 18, cy, cx - 18, cy + 9, fill="#facc15", width=4)
        c.create_line(cx + 18, cy, cx + 58, cy, fill="#facc15", width=4)
        c.create_line(cx + 18, cy, cx + 18, cy + 9, fill="#facc15", width=4)
        c.create_oval(cx - 4, cy - 4, cx + 4, cy + 4, fill="#facc15", outline="#0f172a")

        # Corner frame title
        c.create_rectangle(8, 8, 156, 30, fill="#0f172a", outline="#334155")
        c.create_text(82, 19, text="YAPAY UFUK (ADI)", fill="#cbd5e1", font=("Segoe UI", 9, "bold"))

    def _draw_chart(self) -> None:
        c = self.chart_canvas
        c.delete("all")
        w, h = 500, 380
        pad_l, pad_r, pad_t, pad_b = 48, 18, 34, 24
        plot_w = w - pad_l - pad_r
        plot_h = h - pad_t - pad_b

        def deg_to_y(deg: float) -> float:
            clamped = max(-90.0, min(90.0, deg))
            return pad_t + ((90.0 - clamped) / 180.0) * plot_h

        for deg in (-90, -45, 0, 45, 90):
            y = deg_to_y(deg)
            c.create_line(pad_l, y, w - pad_r, y, fill="#1e293b" if deg != 0 else "#475569", dash=(4, 4) if deg != 0 else ())
            c.create_text(pad_l - 8, y, text=f"{deg:+d}°", anchor=tk.E, fill="#94a3b8", font=("Consolas", 9))

        c.create_rectangle(pad_l, pad_t, w - pad_r, h - pad_b, outline="#334155")
        c.create_text(pad_l + 6, 16, text="CANLI GRAFIK (-90° .. +90°)", anchor=tk.W, fill="#cbd5e1", font=("Segoe UI", 9, "bold"))
        c.create_text(w - 115, 16, text="● Roll", anchor=tk.W, fill="#38bdf8", font=("Segoe UI", 9, "bold"))
        c.create_text(w - 62, 16, text="● Pitch", anchor=tk.W, fill="#fbbf24", font=("Segoe UI", 9, "bold"))

        if len(self.roll_history) >= 2:
            step = plot_w / (MAX_SAMPLES - 1)
            offset = MAX_SAMPLES - len(self.roll_history)
            roll_pts = []
            pitch_pts = []
            for idx, (r_val, p_val) in enumerate(zip(self.roll_history, self.pitch_history)):
                x = pad_l + (offset + idx) * step
                roll_pts.extend([x, deg_to_y(r_val)])
                pitch_pts.extend([x, deg_to_y(p_val)])
            c.create_line(roll_pts, fill="#38bdf8", width=2, smooth=False)
            c.create_line(pitch_pts, fill="#fbbf24", width=2, smooth=False)

    def _on_close(self) -> None:
        self.stop_event.set()
        if self.ser is not None:
            try:
                self.ser.close()
            except Exception:
                pass
        self.root.destroy()


def main() -> None:
    root = tk.Tk()
    ImuViewerApp(root, PORT, BAUD)
    root.mainloop()


if __name__ == "__main__":
    main()
