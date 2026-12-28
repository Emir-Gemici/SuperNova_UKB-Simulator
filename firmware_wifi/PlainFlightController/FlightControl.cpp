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
* @file   FlightControl.cpp
* @brief  This class contains methods to operate the flight controller.
*/

#include "FlightControl.hpp"
#include "InternalConfig.hpp"
#include "Monitor.hpp"
#include "WifiGcsBridge.hpp"
#if defined(SUPERNOVA_UART_RELAY)
#include "SerialMonitor.hpp"
#endif



/**
* @brief  Starts the flight control process  
*/
void
FlightControl::begin()
{
  modelConfig();

  Serial.begin(InternalConfig::USB_BAUD);
  if (Serial)
  {
    delay(3000);  //Need to wait by this magic number or some console data will be lost while PC is connecting.
    Serial.print("PlainFlightController: ");
    Serial.println(InternalConfig::SOFTWARE_VERSION);
  }

  myModel->begin(); //Sets the models servo/esc/pass-through outputs 

  if constexpr(Config::ESP32S3.HAS_NEOPIXEL)
  {
    statusLedNeopixel.begin();
  }
  else
  {
    statusLed.begin();
  }

  if constexpr(Config::USE_EXTERNAL_LED)
  {
    externLed.begin();
  }

  imu.begin();
  imu.setMadgwickWeighting(IMU::MADGWICK_WARM_UP_WEIGHTING);
  imuData = imu.getImuData();

  if (imu.isFaulted())
  {
    Serial.println("Faulted");
    m_flightState = DemandProcessor::FlightState::FAULTED;
  }
  else
  {
    if (!config.begin())
    {
      Serial.println("Config not ok! rebooting...");
      delay(3000);
      ESP.restart();
    }

    ImuAxisConfig::set(config.getImuSwapXY(), config.getImuInvRoll(), config.getImuInvPitch());
    RcCalConfig::load(config.getRcCalMin(), config.getRcCalMid(), config.getRcCalMax());

    batteryMonitor.begin(config.getBatteryScaler());

    if constexpr (Config::USE_BATTERY_TELEMETRY || (Config::GNSS_TYPE != GnssType::NONE))
    {
      if constexpr (Config::GNSS_TYPE != GnssType::NONE)  // The only function of GNSS is for telemetry
      {
        gnss.beginSafe(*InternalConfig::GNSS_UART, 
                        InternalConfig::resolveRxPin(Config::GNSS_SERIAL_PORT), 
                        InternalConfig::resolveTxPin(Config::GNSS_SERIAL_PORT));
      }
      telemetryManager.begin(rc.getTelemetry(), 
          InternalConfig::TELEMETRY_BATTERY_PERIOD_MS, 
          InternalConfig::TELEMETRY_GNSS_PERIOD_MS);
    }
  }

  Monitor::beginAll(*this);

  // A reset must return to USB without repeating the last RF start request.
}


/**
* @brief  Instantiates the model type  
*/
void
FlightControl::modelConfig()
{
  if constexpr(Config::MODEL_TYPE == ModelType::PLANE_FULL_HOUSE)
  {
    myModel = new PlaneFullHouse();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::PLANE_FULL_HOUSE_V_TAIL)
  {
    myModel = new PlaneFullHouseVTail();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::PLANE_ADVANCED_RUDDER_ELEVATOR)
  {
    myModel = new PlaneAdvancedRudderElevator();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::PLANE_RUDDER_ELEVATOR)
  {
    myModel = new PlaneRudderElevator();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::PLANE_V_TAIL)
  {
    myModel = new PlaneVTail();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::PLANE_FLYING_WING)
  {
    myModel = new PlaneFlyingWing();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::QUAD_X_COPTER)
  {
    myModel = new QuadXCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::QUAD_P_COPTER)
  {
    myModel = new QuadPlusCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::BI_COPTER)
  {
    myModel = new BiCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::CHINOOK_COPTER)
  {
    myModel = new ChinookCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::TRI_COPTER)
  {
    myModel = new TriCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::DUAL_COPTER)
  {
    myModel = new DualCopter();
  }
  else if constexpr(Config::MODEL_TYPE == ModelType::SINGLE_COPTER)
  {
    myModel = new SingleCopter();
  }
}


/**
* @brief  Runs the flight control process  
*/
void
FlightControl::operate()
{
  const float timedelta = loopRateControl();
  imu.operate(timedelta, &m_flightState);
  if constexpr (Config::USE_MONITOR && (Config::MONITOR_SOURCE == MonitorSource::GCS))
  {
    // The stick-operated configurator shares the GCS AP. A high stick at
    // power-up must never start a second SSID or retry a failed RF start.
    rc.setWifiAvailable(WifiGcsBridge::running());
  }
  rc.process(&m_flightState, &m_lastFlightState, config.getRates(), config.getMaxAngles());
  checkStateChange();
  batteryMonitor.operate();

  // GPS is only gathered and sent when hardware is actually fitted.
  // When GNSS_TYPE == NONE the compiler eliminates this entire block.
  if constexpr (Config::GNSS_TYPE != GnssType::NONE)
  {
    gnss.update();
    
    if (gnss.hasNewData())
    {
      gnss.getData(m_lastGnss);
      telemetryManager.updateGnss(m_lastGnss);
    }
  }
  if constexpr (Config::USE_BATTERY_TELEMETRY)
  {
    telemetryManager.updateBattery(batteryMonitor.getVoltage());
  }

  if constexpr(Config::ESP32S3.HAS_NEOPIXEL)
  {
    statusLedNeopixel.operate(static_cast<uint32_t>(m_flightState));
  }
  else
  {
    statusLed.operate(static_cast<uint32_t>(m_flightState));
  }

  if constexpr(Config::USE_EXTERNAL_LED)
  {
    externLed.operate(static_cast<uint32_t>(m_flightState));
  }

  if (!imu.isOk())
  {
    m_flightState = DemandProcessor::FlightState::FAULTED;
  }

  switch (m_flightState)
  {
  case DemandProcessor::FlightState::CALIBRATE:
    doCalibrateState();
    break;

  case DemandProcessor::FlightState::WAITING_TO_DISARM:
  case DemandProcessor::FlightState::DISARMED:
    doDisarmedState();
    break;

  default://Intentional fall through
  case DemandProcessor::FlightState::PASS_THROUGH:
    doPassThroughState();
    break;

  case DemandProcessor::FlightState::RATE:
    doRateState();
    break;

  case DemandProcessor::FlightState::FAILSAFE:
    doFailSafeState();
    break;

  case DemandProcessor::FlightState::SELF_LEVELLED:
    doLevelledState();
    break;

  case DemandProcessor::FlightState::ACRO_TRAINER:
    doAcroTrainerState();
    break;

  case DemandProcessor::FlightState::AP_WIFI:
    doWifiApState();
    break;

  case DemandProcessor::FlightState::FAULTED:
    doFaultedState();
    break;

  case DemandProcessor::FlightState::PROP_HANG:
    doPropHangState();
    break;
  }

  if constexpr (Config::USE_MONITOR && (Config::MONITOR_SOURCE == MonitorSource::GCS))
  {
    if (WifiGcsBridge::poll())
    {
      m_wifiCmdLen = 0U;
    }
    handleSerialCommands();
  }

  Monitor::updateAll(*this);
}


/**
* @brief  Allows the gyro to calibrate and Madgwick filter to gain position.
*/
void
FlightControl::doCalibrateState()
{
  if (imu.calibrateGyro())
  {
    //Complete so set madgwick to flight weighting...
    imu.setMadgwickWeighting(IMU::MADGWICK_FLIGHT_WEIGHTING);
    //Determine next state to go to...
    m_flightState = (rc.isArmed()) ? DemandProcessor::FlightState::WAITING_TO_DISARM : DemandProcessor::FlightState::DISARMED;
  }

  myModel->servoMixer(rc.getDemands(), config.getServoTrims());
  myModel->motorMixer(&DemandProcessor::DEFAULT_DEMANDS);  //Ensure motors do not operate
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when disarmed.
*/
void
FlightControl::doDisarmedState()
{
  myModel->servoMixer(rc.getDemands(), config.getServoTrims());
  myModel->motorMixer(&DemandProcessor::DEFAULT_DEMANDS);  //Ensure motors do not operate
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when in pass through mode.
*/
void
FlightControl::doPassThroughState()
{
  DemandProcessor::Demands demands = *rc.getDemands();
  myModel->servoMixer(&demands, config.getServoTrims());

  if constexpr(Config::USE_LOW_VOLTS_CUT_OFF)
  {
    demands.throttle = batteryMonitor.limitThrottle(demands.throttle, rc.throttleIsHigh(), RxBase::MIN_NORMALISED);
  }

  myModel->motorMixer(&demands);
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when in gyro rate mode.
*/
void
FlightControl::doRateState()
{
  DemandProcessor::Demands demands = *rc.getDemands();
  processPIDF(&demands);
  myModel->servoRateMixer(&demands, config.getServoTrims());

  if constexpr(Config::USE_LOW_VOLTS_CUT_OFF)
  {
    demands.throttle = batteryMonitor.limitThrottle(demands.throttle, rc.throttleIsHigh(), RxBase::MIN_NORMALISED);
  }

  myModel->motorRateMixer(&demands);
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when in self levelled mode.
*/
void
FlightControl::doFailSafeState()
{
  if constexpr (InternalConfig::MODEL_IS_MULTICOPTER)
  {
    //TODO - auto level & reduce throttle rather than just drop
    //For multicopters default demands to stop all motors from spinning.
    //Multicopters will fall out of the sky upon failsafe.
    myModel->servoMixer(&DemandProcessor::DEFAULT_DEMANDS, config.getServoTrims());
    myModel->motorMixer(&DemandProcessor::DEFAULT_DEMANDS);
    myModel->handlePassThroughChannels(rc.getNormalisedRcData());
  }
  else
  {
    doLevelledState();
  }
}


/**
* @brief  Defines what is done when in self levelled mode.
*/
void
FlightControl::doLevelledState()
{
  DemandProcessor::Demands demands = *rc.getDemands();

  //Angle demand is the error/difference between the stick demand and attitude of the model
  int32_t rollDemand = demands.roll - static_cast<int32_t>(((imuData->roll + config.getRollTrim()) * 100.0f));
  //Map error/difference from angle to degrees per second to produce roll rate
  rollDemand = map32(rollDemand, -config.getMaxRollAngle(), config.getMaxRollAngle(), -config.getRollRate(), config.getRollRate());
  demands.roll = constrain(rollDemand, -config.getRollRate(), config.getRollRate());
  //Repeat calculations for pitch...
  int32_t pitchDemand = demands.pitch - static_cast<int32_t>(((imuData->pitch + config.getPitchTrim()) * 100.0f));
  pitchDemand = map32(pitchDemand, -config.getMaxPitchAngle(), config.getMaxPitchAngle(), -config.getPitchRate(), config.getPitchRate());
  demands.pitch = constrain(pitchDemand, -config.getPitchRate(), config.getPitchRate());

  processPIDF(&demands);
  myModel->servoRateMixer(&demands, config.getServoTrims());

  if constexpr(Config::USE_LOW_VOLTS_CUT_OFF)
  {
    demands.throttle = batteryMonitor.limitThrottle(demands.throttle, rc.throttleIsHigh(), RxBase::MIN_NORMALISED);
  }

  myModel->motorRateMixer(&demands);  
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when in acro trainer mode.
* @note   When pitch and roll are centred we self level otherwise we operate in rate mode.
* @note   When sticks become centred the control system gets a step response, as a result we purposely use ACRO_TRAINER_LEVEL_RATE to limit...
* @note   ... how quickly we recover otherwise our normal flight gains can cause overshoot due to the step response. This overshoot can exceed...
* @note   ...the gyro degs/sec setting and clip the gyro response in turn screwing up the Madgwick filter level reference...
* @note   ...This is more of a problem with multicopters motors that can respond very quickly.
*/
void
FlightControl::doAcroTrainerState()
{
  DemandProcessor::Demands demands = *rc.getDemands();

  if ((0 == demands.pitch) && (0 == demands.roll))
  {
    //Sticks are centred so self level
    DemandProcessor::Demands demands = *rc.getDemands();

    //Angle demand is the error/difference between the stick demand and attitude of the model
    int32_t rollDemand = demands.roll - static_cast<int32_t>(((imuData->roll + config.getRollTrim()) * 100.0f));
    //Map error/difference from angle to degrees per second to produce roll rate
    rollDemand = map32(rollDemand, -config.getMaxRollAngle(), config.getMaxRollAngle(), -ACRO_TRAINER_RECOVERY_RATE, ACRO_TRAINER_RECOVERY_RATE);
    demands.roll = constrain(rollDemand, -ACRO_TRAINER_RECOVERY_RATE, ACRO_TRAINER_RECOVERY_RATE);

    //Repeat calculations for pitch...
    int32_t pitchDemand = demands.pitch - static_cast<int32_t>(((imuData->pitch + config.getPitchTrim()) * 100.0f));
    pitchDemand = map32(pitchDemand, -config.getMaxPitchAngle(), config.getMaxPitchAngle(), -ACRO_TRAINER_RECOVERY_RATE, ACRO_TRAINER_RECOVERY_RATE);
    demands.pitch = constrain(pitchDemand, -ACRO_TRAINER_RECOVERY_RATE, ACRO_TRAINER_RECOVERY_RATE);

    processPIDF(&demands);
    myModel->servoRateMixer(&demands, config.getServoTrims());

    if constexpr(Config::USE_LOW_VOLTS_CUT_OFF)
    {
      demands.throttle = batteryMonitor.limitThrottle(demands.throttle, rc.throttleIsHigh(), RxBase::MIN_NORMALISED);
    }

    myModel->motorRateMixer(&demands);    
    myModel->handlePassThroughChannels(rc.getNormalisedRcData());
  }
  else
  {
    doRateState();
  }
}


/**
* @brief  Defines what is done when in prop hanging state.
*/
void
FlightControl::doPropHangState()
{
  DemandProcessor::Demands demands = *rc.getDemands();

  if constexpr(Config::PROP_HANG_TAIL_SITTER_MODE)
  {
    //Swap roll and yaw controls for prop hanging.
    int32_t rollDemand;

    if (Config::PROP_HANG_REVERSE_ROLL_DEMAND)
    {
      rollDemand = -demands.roll - static_cast<int32_t>(((imuData->yaw + config.getYawTrim()) * 100.0f));
    }
    else
    {
      rollDemand = demands.roll - static_cast<int32_t>(((imuData->yaw + config.getYawTrim()) * 100.0f));
    }

    if constexpr(Config::PROP_HANG_REVERSE_YAW_DEMAND)
    {
      demands.yaw = -demands.yaw;
    }

    demands.roll = demands.yaw;
    //Angle demand is the error/difference between the stick demand and attitude of the model
    //Map error/difference from angle to degrees per second to produce roll rate
    rollDemand = map32(rollDemand, -config.getMaxRollAngle(), config.getMaxRollAngle(), -config.getYawRate(), config.getYawRate());
    demands.yaw = constrain(rollDemand, -config.getYawRate(), config.getYawRate());
    //Repeat calculations for pitch...
    int32_t pitchDemand = demands.pitch - static_cast<int32_t>(((imuData->pitch + config.getPitchTrim()) * 100.0f));
    pitchDemand = map32(pitchDemand, -config.getMaxPitchAngle(), config.getMaxPitchAngle(), -config.getPitchRate(), config.getPitchRate());
    demands.pitch = constrain(pitchDemand, -config.getPitchRate(), config.getPitchRate());
  }
  else
  {
    //Angle demand is the error/difference between the stick demand and attitude of the model
    int32_t yawDemand = demands.yaw - static_cast<int32_t>(((imuData->yaw + config.getYawTrim()) * 100.0f));
    //Map error/difference from angle to degrees per second to produce roll rate
    yawDemand = map32(yawDemand, -config.getMaxRollAngle(), config.getMaxRollAngle(), -config.getYawRate(), config.getYawRate());
    demands.yaw = constrain(yawDemand, -config.getYawRate(), config.getYawRate());
    //Repeat calculations for pitch...
    int32_t pitchDemand = demands.pitch - static_cast<int32_t>(((imuData->pitch + config.getPitchTrim()) * 100.0f));
    pitchDemand = map32(pitchDemand, -config.getMaxPitchAngle(), config.getMaxPitchAngle(), -config.getPitchRate(), config.getPitchRate());
    demands.pitch = constrain(pitchDemand, -config.getPitchRate(), config.getPitchRate());
  }

  processPIDF(&demands);
  myModel->servoRateMixer(&demands, config.getServoTrims());

  if constexpr(Config::USE_LOW_VOLTS_CUT_OFF)
  {
    demands.throttle = batteryMonitor.limitThrottle(demands.throttle, rc.throttleIsHigh(), RxBase::MIN_NORMALISED);
  }

  myModel->motorRateMixer(&demands);  
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());
}


/**
* @brief  Defines what is done when in wifi configurator mode.
*/
void
FlightControl::doWifiApState()
{
  myModel->servoMixer(&DemandProcessor::DEFAULT_DEMANDS, config.getServoTrims());
  myModel->motorMixer(&DemandProcessor::DEFAULT_DEMANDS);  
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());

  batteryMonitor.setVoltageScaler(config.getBatteryScaler());
  config.updateBatteryVoltage(batteryMonitor.getVoltage());
  config.updateImuAngles((imuData->pitch + config.getPitchTrim()), (imuData->roll + config.getRollTrim()), (imuData->yaw + config.getYawTrim()));
  config.operate();
}


/**
* @brief  Defines what is done when faulted.
* @note   Only gets here from I2C read error, model will operate in pass through with no throttle.
* @note   If using mutlicopter then you are going to fall out of the sky !
*/
void
FlightControl::doFaultedState()
{  
  //bad things happened
  const DemandProcessor::Demands demands = *rc.getDemands();
  myModel->servoMixer(&demands, config.getServoTrims());
  myModel->motorMixer(&DemandProcessor::DEFAULT_DEMANDS);  
  myModel->handlePassThroughChannels(rc.getNormalisedRcData());

  if (imu.isOk() && (!imu.isFaulted()) && (CTimer::State::EXPIRED == faultRecoveryTimer.getState()))
  {
    //Allow recovery if IMU is ok and we have held fault state for the set time.
    m_flightState = DemandProcessor::FlightState::PASS_THROUGH;
  }
}


/**
* @brief  When flight state changes i gain is zeroed out.
*/
void
FlightControl::checkStateChange()
{
  if (m_flightState != m_lastFlightState)
  {
    rollPIDF.iTermReset();
    pitchPIDF.iTermReset();
    yawPIDF.iTermReset();

    if (DemandProcessor::FlightState::FAULTED == m_flightState)
    {
      //Just entered faulted state so set recovery timer.
      faultRecoveryTimer.set(FAULT_STATE_TIMOUT);
    }

    if constexpr (Config::USE_MONITOR && (Config::MONITOR_SOURCE == MonitorSource::GCS))
    {
      if (DemandProcessor::FlightState::AP_WIFI == m_lastFlightState)
      {
        config.stopWifiConfigurator();
      }
    }

    m_lastFlightState = m_flightState;
  }
}


/**
* @brief  Processes pitch, roll and yaw PIDF's.
* @param  demands Structure of demand upon the system
* @param  roll  demand
* @param  yaw   demand
*/
void
FlightControl::processPIDF(DemandProcessor::Demands * const demands)
{
  demands->pitch = pitchPIDF.pidfController(demands->pitch, static_cast<int32_t>(imuData->sensor.gyro_Y * 100.0f), config.getPitchGains());
  demands->roll = rollPIDF.pidfController(demands->roll, static_cast<int32_t>(imuData->sensor.gyro_X * 100.0f), config.getRollGains());
  float gyro_Z = imuData->sensor.gyro_Z;

  if constexpr(InternalConfig::MODEL_IS_MULTICOPTER)
  {
    //Multicopter only
    demands->yaw = yawPIDF.pidfController(demands->yaw, static_cast<int32_t>(gyro_Z * 100.0f), config.getYawGains());
  }
  else
  {
    //Fixed wing only
    if constexpr(Config::USE_HEADING_HOLD)
    {
      if (rc.headingHoldActive() || rc.propHangActive())
      {
        //Apply i gain to yaw
        demands->yaw = yawPIDF.pidfController(demands->yaw, static_cast<int32_t>(gyro_Z * 100.0f), config.getYawGains());
      }
      else
      {
        //Do not apply i gain to yaw
        yawPIDF.iTermReset();
        PIDF::Gains yawGains = *config.getYawGains();
        yawGains.i = 0;
        demands->yaw = yawPIDF.pidfController(demands->yaw, static_cast<int32_t>(gyro_Z * 100.0f), &yawGains);
      }
    }
    else
    {
      //Never apply i gain to yaw
      yawPIDF.iTermReset();
      PIDF::Gains yawGains = *config.getYawGains();
      yawGains.i = 0;
      demands->yaw = yawPIDF.pidfController(demands->yaw, static_cast<int32_t>(gyro_Z * 100.0f), &yawGains);
    }
  }
}


/**
* @brief  Handles non-blocking USB serial and Wi-Fi TCP calibration commands in GCS monitor mode.
*/
void
FlightControl::handleSerialCommands()
{
  pollCommandStream(Serial, m_serialCmdBuf, m_serialCmdLen, sizeof(m_serialCmdBuf));
  if (WifiGcsBridge::hasClient())
  {
    pollCommandStream(WifiGcsBridge::client(), m_wifiCmdBuf, m_wifiCmdLen, sizeof(m_wifiCmdBuf));
  }
}


void
FlightControl::pollCommandStream(Stream& stream, char* buf, uint8_t& len, size_t bufSize)
{
  // Bound work per flight iteration, including when a TCP peer sends continuously.
  for (size_t remaining = bufSize; remaining > 0U && stream.available() > 0; --remaining)
  {
    const int rxByte = stream.read();
    if (rxByte < 0)
    {
      break;
    }

    const char c = static_cast<char>(rxByte);
    if ((c == '\n') || (c == '\r'))
    {
      if (len >= bufSize)
      {
        len = 0U; // Discard the entire oversized command, including its suffix.
      }
      else if (len > 0U)
      {
        buf[len] = '\0';
        len = 0U;
        processGcsCommand(buf, stream);
      }
    }
    else if (c >= ' ')
    {
      if (len < (bufSize - 1U))
      {
        buf[len++] = c;
      }
      else
      {
        len = static_cast<uint8_t>(bufSize);
      }
    }
  }
}


void
FlightControl::processGcsCommand(const char* cmd, Print& out)
{
  if (strcmp(cmd, "CAL_LEVEL") == 0)
  {
    if ((!rc.isArmed())
        && (nullptr != imuData)
        && (m_flightState != DemandProcessor::FlightState::CALIBRATE)
        && (m_flightState != DemandProcessor::FlightState::FAULTED))
    {
      const bool ok = config.setLevelTrim(-imuData->roll, -imuData->pitch);
      out.printf("CAL_ACK:%u RT:%.2f PT:%.2f\n", ok ? 1U : 0U, config.getRollTrim(), config.getPitchTrim());
    }
  }
  else if (strcmp(cmd, "RESET_LEVEL") == 0)
  {
    if (!rc.isArmed())
    {
      const bool ok = config.setLevelTrim(0.0f, 0.0f);
      out.printf("CAL_ACK:%u RT:%.2f PT:%.2f\n", ok ? 1U : 0U, config.getRollTrim(), config.getPitchTrim());
    }
  }
  else if (strncmp(cmd, "SET_AXES ", 9) == 0)
  {
    if (!rc.isArmed())
    {
      int s = 0, r = 0, p = 0;
      if (sscanf(cmd + 9, "%d %d %d", &s, &r, &p) == 3)
      {
        ImuAxisConfig::set(s != 0, r != 0, p != 0);
        const bool ok = config.setImuAxes(s != 0, r != 0, p != 0);
        out.printf("AXES_ACK:%u AX:%u,%u,%u\n", ok ? 1U : 0U,
                      config.getImuSwapXY() ? 1U : 0U,
                      config.getImuInvRoll() ? 1U : 0U,
                      config.getImuInvPitch() ? 1U : 0U);
      }
    }
  }
  else if (strcmp(cmd, "RESET_IMU_ALL") == 0)
  {
    if (!rc.isArmed())
    {
      ImuAxisConfig::set(false, false, false);
      const bool ok = config.resetImuAllDefaults();
      out.printf("IMU_RST_ACK:%u\n", ok ? 1U : 0U);
    }
  }
  else if (strcmp(cmd, "RC_CAL_START") == 0)
  {
    if (!rc.isArmed())
    {
      RcCalConfig::startCalibration();
      out.println("RC_CAL_START_ACK:1");
    }
  }
  else if (strcmp(cmd, "RC_CAL_CANCEL") == 0)
  {
    RcCalConfig::cancelCalibration();
    out.println("RC_CAL_CANCEL_ACK:1");
  }
  else if (strcmp(cmd, "RC_CAL_SAVE") == 0)
  {
    if (!rc.isArmed())
    {
      int32_t mins[RcCalConfig::NUM_CAL_CHANNELS] = {};
      int32_t mids[RcCalConfig::NUM_CAL_CHANNELS] = {};
      int32_t maxs[RcCalConfig::NUM_CAL_CHANNELS] = {};
      const bool committed = RcCalConfig::commitCalibration(mins, mids, maxs);
      const bool ok = committed && config.setRcCalibration(mins, mids, maxs);
      out.printf("RC_CAL_SAVE_ACK:%u\n", ok ? 1U : 0U);
    }
  }
  else if (strcmp(cmd, "RC_CAL_RESET") == 0)
  {
    if (!rc.isArmed())
    {
      RcCalConfig::resetDefaults();
      const bool ok = config.resetRcCalibrationDefaults();
      out.printf("RC_CAL_RESET_ACK:%u\n", ok ? 1U : 0U);
    }
  }
  else if (strcmp(cmd, "WIFI_STATUS") == 0)
  {
    WifiGcsBridge::printStatus(out);
  }
#if defined(SUPERNOVA_UART_RELAY)
  else if (strcmp(cmd, "RELAY_STATUS") == 0 && &out == static_cast<Print*>(&Serial))
  {
    SerialMonitor::printRelayStatus(out);
  }
#endif
  else if (strcmp(cmd, "WIFI_ON") == 0 || strcmp(cmd, "WIFI_OFF") == 0)
  {
    // Radio transitions can block or reset the board. Only accept them locally
    // on the bench, never while armed or from the TCP client being controlled.
    const bool enable = strcmp(cmd, "WIFI_ON") == 0;
    if (&out != static_cast<Print*>(&Serial))
    {
      return WifiGcsBridge::printStatus(out, "usb_only");
    }
    const bool atRest = m_flightState == DemandProcessor::FlightState::DISARMED ||
                        m_flightState == DemandProcessor::FlightState::FAILSAFE;
    if (rc.isArmed() || (!atRest && (enable || m_flightState != DemandProcessor::FlightState::AP_WIFI)))
    {
      return WifiGcsBridge::printStatus(out, "busy");
    }
    if (enable)
    {
#if defined(SUPERNOVA_UART_RELAY)
      return WifiGcsBridge::printStatus(out, "uart_relay");
#else
      WifiGcsBridge::begin();
#endif
    }
    else
    {
      if (m_flightState == DemandProcessor::FlightState::AP_WIFI)
      {
        config.stopWifiConfigurator();
      }
      WifiGcsBridge::stop();
      m_wifiCmdLen = 0U;
    }
    WifiGcsBridge::printStatus(out);
  }
}
