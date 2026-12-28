/* 
* Original File Author: D. Gamble (Github: Cyberslug)
*
* Copyright (c) 2026 P.Cook (alias 'plainFlight')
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
* @file   RxBase.hpp
* @brief  Base class for RC receiver implementations providing common interface and normalization.
*/

#pragma once

#include <inttypes.h>
#include "CommonTypes.hpp"

/**
 * @class RxBase
 * @brief Base class for all receiver types, providing common constants, channel mapping, and data structures.
 */
class RxBase
{
   public:
      static constexpr uint32_t MAX_RX_CHANNELS    = 18U;
      static constexpr int32_t MIN_NORMALISED      = -1024;
      static constexpr int32_t MID_NORMALISED      = 0;
      static constexpr int32_t MAX_NORMALISED      = 1024;
      static constexpr int32_t SWITCH_HIGH_NORM    = 512;
      static constexpr int32_t SWITCH_LOW_NORM     = -512;
      static constexpr int32_t LOW_THROTTLE_NORM   = -922;  // Changed to be 5% of range - post test fix

      /**
      * @enum SwitchPosition
      * @brief Enumeration for switch states.
      */
      enum class SwitchPosition : uint32_t
      {
         SW_LOW = 0U,
         SW_MID,
         SW_HIGH
      };

      /**
      * @struct RxPacket
      * @brief Standardized receiver data packet for all receiver types.
      */
      struct RxPacket
      {
         bool failsafe;
         bool lostComms;
         int32_t ch[MAX_RX_CHANNELS];  // Normalised data
      };

      /**
      * @brief Virtual destructor for proper cleanup of derived classes.
      */
      virtual ~RxBase() = default;

      /**
      * @brief Get receiver data packet.
      * @return RxPacket containing failsafe status, communication status, and normalised channel data.
      */
      virtual const RxPacket
      getData() = 0;

      /**
      * @brief Check if communications have been lost.
      * @return true if communications lost, false otherwise.
      */
      virtual const bool
      hasLostCommunications() const = 0;

      /**
      * @brief Get new data from receiver.
      * @return true when new data is available, false otherwise.
      */
      virtual bool
      getDemands() = 0;

      /**
      * @brief Get the receiver's uplink link quality, if this protocol reports one.
      * @param percent  Set to 0 (no link) to 100 (perfect) when this returns true; unchanged otherwise.
      * @return true if link quality is available for this receiver protocol.
      */
      virtual bool
      getLinkQuality(uint8_t& /*percent*/) const { return false; }

      /**
      * @brief Get channel index from channel name.
      * @param name The channel name enum.
      * @return Channel index (0-based).
      */
      virtual uint32_t
      getChannelIndex(RcChannelName name) const = 0;

      /**
      * @brief Helper function to reduce verbosity as  template to enable compile time validation
      * @param name The channel name enum (from RxBase).
      * @return Channel index (0-based).
      */
      template <RcChannelName NAME>
      int32_t getChannel(const RxPacket& data) const
      {
         static_assert(static_cast<uint32_t>(NAME) < static_cast<uint32_t>(RcChannelName::COUNT),
                       "Configuration Error: reading a channel that is not assigned.");
         return data.ch[getChannelIndex(NAME)];
      }

      /**
      * @brief Check if a channel is in the high switch position.
      * @param channelData The normalised channel data to check.
      * @return true if channel value is above high threshold, false otherwise.
      */
      static bool
      isSwitchHigh(const int32_t channelData);

      /**
      * @brief Check if a channel is in the low switch position.
      * @param channelData The normalised channel data to check.
      * @return true if channel value is below low threshold, false otherwise.
      */
      static bool
      isSwitchLow(const int32_t channelData);

      /**
      * @brief Get the 3-position switch state for normalised channel data.
      * @param channelData The normalised channel data to check.
      * @return SwitchPosition enum (LOW, MID, or HIGH).
      */
      static SwitchPosition
      getSwitch3Position(const int32_t channelData);

      /**
      * @brief Get the 2-position switch state for normalised channel data.
      * @param channelData The normalised channel data to check.
      * @return SwitchPosition enum (LOW or HIGH).
      */
      static SwitchPosition
      getSwitch2Position(const int32_t channelData);

   protected:
      RxPacket m_rxData = {true, true, {0}};

      /**
      * @brief Default constructor (protected to prevent direct instantiation).
      */
      RxBase() = default;
};

namespace RcCalConfig
{
  static constexpr uint32_t NUM_CAL_CHANNELS = 8U;
  static constexpr int32_t MIN_VALID_SPAN = 400;
  static constexpr int32_t MIN_HALF_SPAN = 200;

  inline bool isCalibrating = false;
  inline int32_t minVal[NUM_CAL_CHANNELS] = {-1024, -1024, -1024, -1024, -1024, -1024, -1024, -1024};
  inline int32_t midVal[NUM_CAL_CHANNELS] = {0, 0, 0, 0, 0, 0, 0, 0};
  inline int32_t maxVal[NUM_CAL_CHANNELS] = {1024, 1024, 1024, 1024, 1024, 1024, 1024, 1024};

  inline bool recInit = false;
  inline int32_t recMin[NUM_CAL_CHANNELS] = {};
  inline int32_t recMax[NUM_CAL_CHANNELS] = {};
  inline int32_t lastRaw[NUM_CAL_CHANNELS] = {};

  inline int32_t clampNorm(const int32_t v, const int32_t lo, const int32_t hi)
  {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  inline void load(const int32_t mins[NUM_CAL_CHANNELS],
                   const int32_t mids[NUM_CAL_CHANNELS],
                   const int32_t maxs[NUM_CAL_CHANNELS])
  {
    for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
    {
      minVal[i] = mins[i];
      midVal[i] = mids[i];
      maxVal[i] = maxs[i];
    }
  }

  inline bool isCustomCalibrated()
  {
    for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
    {
      if ((minVal[i] != RxBase::MIN_NORMALISED) ||
          (midVal[i] != RxBase::MID_NORMALISED) ||
          (maxVal[i] != RxBase::MAX_NORMALISED))
      {
        return true;
      }
    }
    return false;
  }

  inline void startCalibration()
  {
    isCalibrating = true;
    recInit = false;
  }

  inline void cancelCalibration()
  {
    isCalibrating = false;
    recInit = false;
  }

  inline void resetDefaults()
  {
    isCalibrating = false;
    recInit = false;
    for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
    {
      minVal[i] = RxBase::MIN_NORMALISED;
      midVal[i] = RxBase::MID_NORMALISED;
      maxVal[i] = RxBase::MAX_NORMALISED;
    }
  }

  inline void recordFrame(const int32_t raw[NUM_CAL_CHANNELS], const bool linkValid)
  {
    for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
    {
      lastRaw[i] = raw[i];
    }

    if (isCalibrating && linkValid)
    {
      if (!recInit)
      {
        for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
        {
          recMin[i] = raw[i];
          recMax[i] = raw[i];
        }
        recInit = true;
      }
      else
      {
        for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
        {
          if (raw[i] < recMin[i]) recMin[i] = raw[i];
          if (raw[i] > recMax[i]) recMax[i] = raw[i];
        }
      }
    }
  }

  inline bool commitCalibration(int32_t outMin[NUM_CAL_CHANNELS],
                                int32_t outMid[NUM_CAL_CHANNELS],
                                int32_t outMax[NUM_CAL_CHANNELS])
  {
    isCalibrating = false;
    if (!recInit)
    {
      return false;
    }
    recInit = false;

    for (uint32_t i = 0U; i < NUM_CAL_CHANNELS; i++)
    {
      const int32_t lo = recMin[i];
      const int32_t hi = recMax[i];
      if ((hi - lo) >= MIN_VALID_SPAN)
      {
        outMin[i] = lo;
        outMax[i] = hi;
        const bool isCenteredStick = (i == 0U) || (i == 1U) || (i == 3U);
        if (isCenteredStick && ((lastRaw[i] - lo) >= MIN_HALF_SPAN) && ((hi - lastRaw[i]) >= MIN_HALF_SPAN))
        {
          outMid[i] = lastRaw[i];
        }
        else
        {
          outMid[i] = (lo + hi) / 2;
        }
      }
      else
      {
        outMin[i] = RxBase::MIN_NORMALISED;
        outMid[i] = RxBase::MID_NORMALISED;
        outMax[i] = RxBase::MAX_NORMALISED;
      }
      minVal[i] = outMin[i];
      midVal[i] = outMid[i];
      maxVal[i] = outMax[i];
    }
    return true;
  }

  inline int32_t apply(const uint32_t chIdx, const int32_t rawNorm)
  {
    if (isCalibrating || (chIdx >= NUM_CAL_CHANNELS))
    {
      return rawNorm;
    }
    const int32_t lo = minVal[chIdx];
    const int32_t mid = midVal[chIdx];
    const int32_t hi = maxVal[chIdx];
    if ((hi - lo) < MIN_VALID_SPAN)
    {
      return rawNorm;
    }

    const int32_t clamped = clampNorm(rawNorm, lo, hi);
    const bool isCenteredStick = (chIdx == 0U) || (chIdx == 1U) || (chIdx == 3U);
    if (isCenteredStick && ((mid - lo) >= MIN_HALF_SPAN) && ((hi - mid) >= MIN_HALF_SPAN))
    {
      if (clamped >= mid)
      {
        return ((clamped - mid) * RxBase::MAX_NORMALISED) / (hi - mid);
      }
      else
      {
        return -(((mid - clamped) * (-RxBase::MIN_NORMALISED)) / (mid - lo));
      }
    }

    return (((clamped - lo) * (RxBase::MAX_NORMALISED - RxBase::MIN_NORMALISED)) / (hi - lo)) + RxBase::MIN_NORMALISED;
  }
}
