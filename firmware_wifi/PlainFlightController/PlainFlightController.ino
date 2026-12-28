/* 
* Copyright (c) 2025 P.Cook (alias 'plainFlight')
*
* This file is part of the PlainFlightController distribution (https://github.com/plainFlight/plainFlightController).
* 
* This program is free software: you can redistribute it and/or modify  
* it under the terms of the GNU General Public License as published by  
* the Free Software Foundation, version 3.
*
* This program is distributed in the hope that it will be useful, but 
* WITHOUT ANY WARRANTY; without even the implied warranty of 
* MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU 
* General Public License for more details.
*
* You should have received a copy of the GNU General Public License 
* along with this program. If not, see <http://www.gnu.org/licenses/>.
*/

/**
* @file   plainFlightController.ino 
* @brief  Contains Arduino setup and loop.
*/

#include <new>
#include <esp_rom_sys.h>
#include <esp_system.h>
#include "FlightControl.hpp"
#include "SerialMonitor.hpp"


// Defer construction until setup() so ESP-IDF / Arduino core and Serial0 are initialised first.
alignas(FlightControl) static uint8_t fcStorage[sizeof(FlightControl)];
static FlightControl* plainFlightController = nullptr;

// and the SerialMonitor
SerialMonitor serialMonitor;

// Compatibility with older build commands using -Wl,--wrap=esp_brownout_init.
// Leave the chip's voltage protection enabled, including during RF calibration.
extern "C" void __real_esp_brownout_init(void);
extern "C" void __wrap_esp_brownout_init(void)
{
  __real_esp_brownout_init();
}


void setup() 
{
  esp_rom_printf("[SN] setup start\n");
  esp_rom_printf("[SN] reset=%d cpu=%uMHz GCS WiFi off\n",
                 static_cast<int>(esp_reset_reason()), getCpuFrequencyMhz());
  delay(10);
  Monitor::install(serialMonitor);
  plainFlightController = new (fcStorage) FlightControl();
  plainFlightController->begin(); 
}


void loop() 
{
  plainFlightController->operate();
}
