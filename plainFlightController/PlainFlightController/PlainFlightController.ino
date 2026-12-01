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
#include "FlightControl.hpp"
#include "SerialMonitor.hpp"


// Defer construction until setup() so ESP-IDF / Arduino core and Serial0 are initialised first.
alignas(FlightControl) static uint8_t fcStorage[sizeof(FlightControl)];
static FlightControl* plainFlightController = nullptr;

// and the SerialMonitor
SerialMonitor serialMonitor;


void setup() 
{
  Monitor::install(serialMonitor);
  plainFlightController = new (fcStorage) FlightControl();
  plainFlightController->begin(); 
}


void loop() 
{
  plainFlightController->operate();
}
