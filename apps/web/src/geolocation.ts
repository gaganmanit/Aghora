type Point = Pick<GeolocationCoordinates, 'latitude' | 'longitude'>;

// WebKit can report success with non-finite values. JSON would turn them into null.
export function coordinates({ latitude, longitude }: Point) {
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90
    || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return undefined;
  return { lat: latitude, lng: longitude };
}

export function measuredPosition(coords: Point & Pick<GeolocationCoordinates, 'accuracy'>) {
  const point = coordinates(coords);
  if (!point || !Number.isFinite(coords.accuracy) || coords.accuracy < 0 || coords.accuracy > 100_000) return undefined;
  return { ...point, accuracyM: coords.accuracy };
}

const GPS_TIMEOUT_MS = 5000;

/** The phone's position, or nothing if it is denied, unavailable or slower than 5 seconds. Never rejects. */
export function currentPosition(): Promise<{ lat: number; lng: number } | undefined> {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined;
  if (!geo) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), GPS_TIMEOUT_MS + 500);
    const done = (v: { lat: number; lng: number } | undefined) => {
      clearTimeout(timer);
      resolve(v);
    };
    try {
      geo.getCurrentPosition(
        (p) => done(coordinates(p.coords)),
        () => done(undefined),
        { timeout: GPS_TIMEOUT_MS, maximumAge: 60_000 },
      );
    } catch {
      done(undefined);
    }
  });
}
