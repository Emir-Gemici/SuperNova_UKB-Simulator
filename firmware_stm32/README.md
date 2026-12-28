# SuperNova STM32F103C8T6 (BluePill) — Kablolu GCS / IMU Firmware

`imu_web.py`, `read_imu.py` ve 3B simülatör (`#sim`) ile birebir uyumlu `GCS R:...` telemetri + kalibrasyon firmware'i.

## Bağlantı (BluePill ↔ MPU6050)
| MPU6050 | STM32F103C8T6 |
|---|---|
| `VCC` | `3.3V` |
| `GND` | `GND` |
| `SCL` | `PB6` (`I2C1_SCL`) |
| `SDA` | `PB7` (`I2C1_SDA`) |

- Durum LED'i: `PC13` (yavaş yanıp sönme = MPU6050 OK, hızlı = IMU yok).
- Desteklenen seri komutlar (`500000 baud`): `CAL_LEVEL`, `SET_AXES <swap> <invR> <invP>`, `RC_CAL_START`, `RC_CAL_SAVE`, `RC_CAL_CANCEL`, `RC_CAL_RESET`, `PING`, `STATUS`.

## Derleme (`arduino-cli`)
```powershell
tools\arduino-cli\arduino-cli.exe --config-file tools\arduino-cli\arduino-cli.yaml compile `
  --fqbn "STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8,usb=CDCgen,xserial=generic,upload_method=dfuMethod" `
  firmware_stm32\SuperNova_STM32F103_GCS
```

## Kullanım
```powershell
python imu_web.py COMx
# veya
python read_imu.py COMx
```
