import { SETTING_SCHEMAS, type QrmpDays } from "@aghora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Button, Field, Input } from "../../components/ui";
import { useSettings } from "../../masterData";

/** The generic settings fields leave these keys to `FilingFrequencySetting`. */
export const FILING_FREQUENCY_DEFS = {
  "gst.filing_frequency": {
    label: "GST filing",
    toDraft: (v: unknown) => JSON.stringify(v ?? "monthly"),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
  "gst.qrmp_days": {
    label: "Quarterly GST days",
    toDraft: (v: unknown) => JSON.stringify(v ?? { gstr1: null, gstr3b: null }),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

type Frequency = "monthly" | "quarterly";
const dayText = (n: number | null | undefined) => (n ? String(n) : "");

/**
 * Pass 9, 4.5 (research D1): monthly or quarterly (QRMP) GST filing. Under QRMP the GSTR-1 and
 * GSTR-3B days come from the CA; the due list shows "Enter the quarterly days in Settings" until
 * they are entered, and never guesses them.
 */
export function FilingFrequencySetting() {
  const qc = useQueryClient();
  const settings = useSettings();
  const storedFrequency =
    (settings.data?.get("gst.filing_frequency") as Frequency | undefined) ??
    "monthly";
  const storedDays = settings.data?.get("gst.qrmp_days") as
    | QrmpDays
    | undefined;
  const [frequency, setFrequency] = useState<Frequency>("monthly");
  const [gstr1, setGstr1] = useState("");
  const [gstr3b, setGstr3b] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!settings.data) return;
    setFrequency(storedFrequency);
    setGstr1(dayText(storedDays?.gstr1));
    setGstr3b(dayText(storedDays?.gstr3b));
    // Only the first load fills the fields.
  }, [!!settings.data]);
  const save = useMutation({
    mutationFn: async (v: { frequency: Frequency; days: QrmpDays }) => {
      await api("/api/settings/gst.filing_frequency", {
        method: "PUT",
        body: { value: v.frequency },
      });
      await api("/api/settings/gst.qrmp_days", {
        method: "PUT",
        body: { value: v.days },
      });
    },
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ["settings"] });
      await qc.invalidateQueries({ queryKey: ["compliance"] });
    },
  });
  const onSave = () => {
    setSaved(false);
    const toDay = (s: string) => (s.trim() === "" ? null : Number(s));
    const parsed = SETTING_SCHEMAS["gst.qrmp_days"].safeParse({
      gstr1: toDay(gstr1),
      gstr3b: toDay(gstr3b),
    });
    if (!parsed.success)
      return setProblem("Enter a day from 1 to 28, or leave it empty");
    setProblem(undefined);
    save.mutate({ frequency, days: parsed.data });
  };
  const change = (f: () => void) => {
    f();
    setSaved(false);
  };
  return (
    <section
      id="gst-filing"
      aria-labelledby="settings-gst-filing"
      className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card"
    >
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <CalendarClock className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2
              id="settings-gst-filing"
              className="text-base font-semibold text-slate-900"
            >
              GST filing
            </h2>
            <p className="mt-0.5 text-label text-slate-500">
              Sets the GST dates on the due list. CA to confirm which scheme the
              company is on and the quarterly days.
            </p>
          </div>
        </div>
        {!settings.data ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <div className="space-y-3">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-slate-700">
                How the company files GST
              </legend>
              {(
                [
                  [
                    "monthly",
                    "Monthly",
                    "GSTR-1 by the 11th, GSTR-3B by the 20th.",
                  ],
                  [
                    "quarterly",
                    "Quarterly (QRMP)",
                    "IFF by the 13th in the first two months, returns once a quarter.",
                  ],
                ] as const
              ).map(([value, label, hint]) => (
                <label
                  key={value}
                  className="flex min-h-11 items-start gap-2 text-sm text-slate-800"
                >
                  <input
                    type="radio"
                    name="gst-filing"
                    className="mt-1 size-4"
                    value={value}
                    checked={frequency === value}
                    onChange={() => change(() => setFrequency(value))}
                  />
                  <span>
                    <span className="font-medium">{label}</span>
                    <span className="block text-label text-slate-500">
                      {hint}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {frequency === "quarterly" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="GSTR-1 day"
                  hint="Day of the month after the quarter, from the CA."
                  error={problem}
                >
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={28}
                    value={gstr1}
                    onChange={(e) => change(() => setGstr1(e.target.value))}
                  />
                </Field>
                <Field
                  label="GSTR-3B day"
                  hint="Day of the month after the quarter, from the CA."
                >
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={28}
                    value={gstr3b}
                    onChange={(e) => change(() => setGstr3b(e.target.value))}
                  />
                </Field>
              </div>
            )}
            <ErrorBanner error={save.error} />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                loading={save.isPending}
                onClick={onSave}
              >
                Save GST filing
              </Button>
              {saved && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700"
                >
                  <CircleCheck className="size-4" aria-hidden="true" />
                  Saved
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
