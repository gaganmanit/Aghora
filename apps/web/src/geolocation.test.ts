import { describe, expect, it } from 'vitest';
import { coordinates, measuredPosition } from './geolocation';

describe('location received from the browser', () => {
  it('keeps a valid zero, the equator and the limits of the coordinate system', () => {
    expect(coordinates({ latitude: 0, longitude: 0 })).toEqual({ lat: 0, lng: 0 });
    expect(coordinates({ latitude: -90, longitude: 180 })).toEqual({ lat: -90, lng: 180 });
    expect(measuredPosition({ latitude: 90, longitude: -180, accuracy: 0 })).toEqual({ lat: 90, lng: -180, accuracyM: 0 });
  });

  it('omits both fields if either coordinate is missing, invalid or out of range', () => {
    for (const [latitude, longitude] of [[NaN, NaN], [0, NaN], [Infinity, 0], [91, 4], [-91, 4], [20, -181], [20, 181]] as const) {
      expect(coordinates({ latitude, longitude })).toBeUndefined();
      expect(measuredPosition({ latitude, longitude, accuracy: 2 })).toBeUndefined();
    }
  });

  it('only uses an accuracy accepted by the supplier and equipment forms', () => {
    const coords = { latitude: 23.25, longitude: 77.4 };
    for (const accuracy of [NaN, Infinity, -1, 100001]) {
      expect(measuredPosition({ ...coords, accuracy })).toBeUndefined();
    }
    expect(measuredPosition({ ...coords, accuracy: 5.25 })).toEqual({ lat: 23.25, lng: 77.4, accuracyM: 5.25 });
  });
});
