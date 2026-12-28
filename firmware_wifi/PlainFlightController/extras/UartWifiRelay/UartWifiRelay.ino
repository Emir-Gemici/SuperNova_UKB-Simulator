#include <WiFi.h>
#include <lwip/sockets.h>

namespace
{
constexpr char AP_SSID[] = "SuperNova-FC";
constexpr char AP_PASS[] = "12345678";
constexpr uint16_t TCP_PORT = 14550;
constexpr uint32_t UART_BAUD = 500000;
constexpr int UART_RX = 16;
constexpr int UART_TX = 17;
constexpr size_t FRAME_CAPACITY = 256;

NetworkServer server(TCP_PORT);
NetworkClient client;
char frame[FRAME_CAPACITY];
size_t frameLength = 0;
bool discardFrame = false;
bool serverReady = false;
uint32_t uartBytes = 0;
uint32_t received = 0;
uint32_t forwarded = 0;
uint32_t lastReport = 0;

void forwardFrame()
{
  constexpr char PREFIX[] = "GCS R:";
  if (frameLength <= sizeof(PREFIX) - 1 ||
      memcmp(frame, PREFIX, sizeof(PREFIX) - 1) != 0)
  {
    return;
  }

  ++received;
  if (client.fd() < 0) return;

  const int sent = send(client.fd(), frame, frameLength, MSG_DONTWAIT);
  if (sent == static_cast<int>(frameLength))
  {
    ++forwarded;
  }
  else if (sent >= 0 || (errno != EAGAIN && errno != EWOULDBLOCK))
  {
    client.stop();
  }
}

void receiveTelemetry()
{
  for (size_t i = 0; i < FRAME_CAPACITY; ++i)
  {
    const int byte = Serial2.read();
    if (byte < 0) return;
    ++uartBytes;

    if (byte == '\n')
    {
      if (!discardFrame)
      {
        frame[frameLength++] = '\n';
        forwardFrame();
      }
      frameLength = 0;
      discardFrame = false;
    }
    else if (frameLength < sizeof(frame) - 1 && !discardFrame)
    {
      frame[frameLength++] = static_cast<char>(byte);
    }
    else
    {
      discardFrame = true;
    }
  }
}

void pollClient()
{
  if (!serverReady) return;

  NetworkClient pending = server.accept();
  if (pending)
  {
    client.stop();
    client = pending;
  }
  if (client.fd() >= 0)
  {
    if (!client.connected())
    {
      client.stop();
      return;
    }
    // The bench bridge only forwards telemetry from the S3.
    uint8_t ignored[64];
    const int waiting = client.available();
    if (waiting > 0)
    {
      client.read(ignored, min(static_cast<size_t>(waiting), sizeof(ignored)));
    }
  }
}
}  // namespace

void setup()
{
  Serial.begin(115200);
  Serial2.setRxBufferSize(2048);
  Serial2.begin(UART_BAUD, SERIAL_8N1, UART_RX, UART_TX);
  WiFi.persistent(false);
  if (!WiFi.softAP(AP_SSID, AP_PASS, 1, 0, 2) ||
      WiFi.softAPIP() != IPAddress(192, 168, 4, 1))
  {
    Serial.println("RELAY AP failed");
    WiFi.mode(WIFI_OFF);
    return;
  }
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  server.begin();
  serverReady = static_cast<bool>(server);
  if (!serverReady)
  {
    Serial.println("RELAY TCP failed");
    server.end();
    WiFi.mode(WIFI_OFF);
    return;
  }
  server.setNoDelay(true);
  Serial.println("RELAY AP SuperNova-FC 192.168.4.1:14550, UART2 RX16 TX17 500000 8N1");
}

void loop()
{
  pollClient();
  receiveTelemetry();
  const uint32_t now = millis();
  if (now - lastReport >= 1000)
  {
    lastReport = now;
    Serial.printf("RELAY ok=%d uart_frames=%lu tcp_frames=%lu stations=%d client=%d uart_bytes=%lu\n",
                  static_cast<int>(serverReady), static_cast<unsigned long>(received),
                  static_cast<unsigned long>(forwarded), static_cast<int>(WiFi.softAPgetStationNum()),
                  static_cast<int>(client.fd() >= 0), static_cast<unsigned long>(uartBytes));
  }
  delay(1);
}
