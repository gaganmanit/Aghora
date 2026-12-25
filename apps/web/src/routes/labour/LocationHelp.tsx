import { MapPinOff } from 'lucide-react';
import { useEffect, useState } from 'react';

/** Pass 11, 4.2 (research R2, U10): what to do when the phone refuses location to the app. */
export const LOCATION_HELP =
  "Location is off for this app. Open the phone's Settings, then Apps, Chrome (or the installed app), Permissions, Location, Allow. Attendance still saves without it.";

/** "denied" when the browser says location is refused; null while unknown or where it cannot say. */
export function useLocationDenied(): boolean {
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    let live = true;
    let status: PermissionStatus | undefined;
    const update = () => live && setDenied(status?.state === 'denied');
    const perms = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (!perms?.query) return;
    perms
      .query({ name: 'geolocation' })
      .then((s) => {
        status = s;
        update();
        s.addEventListener?.('change', update);
      })
      .catch(() => {});
    return () => {
      live = false;
      status?.removeEventListener?.('change', update);
    };
  }, []);
  return denied;
}

/** Shows the help only when location is refused. Attendance saves either way. */
export function LocationHelp({ className }: { className?: string }) {
  const denied = useLocationDenied();
  if (!denied) return null;
  return <LocationHelpText className={className} />;
}

/** The help itself, also shown on design 11's "Your first day" as a help line. */
export function LocationHelpText({ className }: { className?: string }) {
  return (
    <p className={`flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ${className ?? ''}`}>
      <MapPinOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{LOCATION_HELP}</span>
    </p>
  );
}
