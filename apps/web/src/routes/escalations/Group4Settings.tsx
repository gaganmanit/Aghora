import { OFFICE_WHATSAPP_DEFS, OfficeWhatsAppSetting } from '../quality/OfficeWhatsAppSetting';
import { FILING_FREQUENCY_DEFS, FilingFrequencySetting } from './FilingFrequencySetting';

/** Pass 9, Group 4: settings kept by their own cards, so the page's generic fields leave them alone. */
export const GROUP4_SETTING_DEFS = {
  ...OFFICE_WHATSAPP_DEFS,
  ...FILING_FREQUENCY_DEFS,
} as const;

/** Pass 9, Group 4's settings cards, mounted once on the Settings page. */
export function Group4Settings() {
  return (
    <>
      <OfficeWhatsAppSetting />
      <FilingFrequencySetting />
    </>
  );
}
