import { OFFICE_WHATSAPP_DEFS, OfficeWhatsAppSetting } from '../quality/OfficeWhatsAppSetting';
import { FILING_FREQUENCY_DEFS, FilingFrequencySetting } from './FilingFrequencySetting';
import { ROLE_DEFAULT_DEFS } from '../../dashboards/RoleDefaults';
import { DEVELOPMENT_DLP_DEFS, DevelopmentDlpSetting } from '../quality/DevelopmentDlpSetting';
import { ADVANCE_TAX_DEFS, AdvanceTaxSetting } from './AdvanceTaxSetting';

/** Pass 9, Group 4: settings kept by their own cards, so the page's generic fields leave them alone. */
export const GROUP4_SETTING_DEFS = {
  ...OFFICE_WHATSAPP_DEFS,
  ...FILING_FREQUENCY_DEFS,
  ...ROLE_DEFAULT_DEFS,
  ...DEVELOPMENT_DLP_DEFS,
  ...ADVANCE_TAX_DEFS,
} as const;

/** Pass 9, Group 4's settings cards, mounted once on the Settings page. */
export function Group4Settings() {
  return (
    <>
      <OfficeWhatsAppSetting />
      <FilingFrequencySetting />
      <DevelopmentDlpSetting />
      <AdvanceTaxSetting />
    </>
  );
}
