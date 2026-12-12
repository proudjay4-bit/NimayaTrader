// react-joyride v3 (installed at the app root) only ships named exports, while the
// vendored dtrader-template imports the v2-style default. Re-export the named
// component as default for vendor modules only (rule-scoped alias in rsbuild.config.ts).
import { Joyride } from 'react-joyride';

export default Joyride;
export * from 'react-joyride';
