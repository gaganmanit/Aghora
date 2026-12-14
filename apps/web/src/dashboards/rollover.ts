/** A late network response must never reset the next Indian midnight. */
export function scheduleIstRollover(refresh: () => void) {
  const day = 86_400_000;
  let timer: number;
  const schedule = () => {
    timer = window.setTimeout(
      () => {
        schedule();
        refresh();
      },
      day - ((Date.now() + 330 * 60_000) % day) + 500,
    );
  };
  schedule();
  return () => window.clearTimeout(timer);
}
