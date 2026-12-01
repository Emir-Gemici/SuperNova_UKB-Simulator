import sys
import time
import serial

port = sys.argv[1] if len(sys.argv) > 1 else "COM7"
duration = float(sys.argv[2]) if len(sys.argv) > 2 else 8.0
baud = 500000

ser = None
for attempt in range(6):
    try:
        s = serial.Serial(baudrate=baud, timeout=0.5)
        s.port = port
        s.rts = False
        s.dtr = True
        s.open()
        ser = s
        break
    except Exception as e:
        if attempt == 5:
            print(f"Failed to open {port}: {e}", file=sys.stderr)
            sys.exit(1)
        time.sleep(1.0)

print(f"Connected to {port} at {baud} baud (duration={duration}s, 0=continuous)...", flush=True)
start = time.time()
lines = 0
try:
    while duration <= 0 or (time.time() - start) < duration:
        raw = ser.readline()
        if raw:
            text = raw.decode("utf-8", errors="replace").rstrip()
            if text:
                print(text, flush=True)
                lines += 1
except KeyboardInterrupt:
    pass
finally:
    ser.close()
print(f"--- Done ({lines} lines received) ---", flush=True)
