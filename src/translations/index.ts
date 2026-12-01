// One catalog per offered language. English has none: it renders from the inline
// `i18n_default_text`, so seeding it would only duplicate the fallback.
import AR from './ar.json';
import BN from './bn.json';
import DE from './de.json';
import ES from './es.json';
import FR from './fr.json';
import IT from './it.json';
import KO from './ko.json';
import MN from './mn.json';
import PL from './pl.json';
import PT from './pt.json';
import RU from './ru.json';
import SI from './si.json';
import SW from './sw.json';
import TA from './ta.json';
import VI from './vi.json';
import ZH_CN from './zh_cn.json';
import ZH_TW from './zh_tw.json';

export const CATALOGS = {
    AR,
    BN,
    DE,
    ES,
    FR,
    IT,
    SW,
    KO,
    MN,
    PL,
    PT,
    RU,
    SI,
    TA,
    VI,
    ZH_CN,
    ZH_TW,
} as const;
