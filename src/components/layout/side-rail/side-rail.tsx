import { observer } from 'mobx-react-lite';
import { Link } from 'react-router';
import useModalManager from '@/hooks/useModalManager';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import { useStore } from '@/hooks/useStore';
import { getActiveTabUrl } from '@/utils/getActiveTabUrl';
import { OFFERED_LANGUAGES } from '@/utils/offered-languages';
import {
    LabelPairedGlobeSmRegularIcon,
    LabelPairedHouseBlankSmRegularIcon,
    LabelPairedMessageLinesSmRegularIcon,
} from '@deriv/quill-icons';
import { LegacyThemeDarkIcon, LegacyThemeLightIcon } from '@deriv/quill-icons/Legacy';
import { useTranslations } from '@deriv-com/translations';
import { DesktopLanguagesModal, Tooltip } from '@deriv-com/ui';
import { AppLogo } from '../app-logo';
import './side-rail.scss';

// The modal's language type expects an icon, but the rail (like the footer) shows
// language names only.
const LANGUAGES = OFFERED_LANGUAGES.map(language => ({ ...language, icon: null }));

const SideRail = observer(() => {
    const { currentLang = 'EN', localize, switchLanguage } = useTranslations();
    const { hideModal, isModalOpenFor, showModal } = useModalManager();
    const { is_dark_mode_on, toggleTheme } = useThemeSwitcher();
    const { dashboard } = useStore() ?? {};

    return (
        <nav className='side-rail' aria-label={localize('Main navigation')}>
            <div className='side-rail__top'>
                <AppLogo />
                <div className='side-rail__item'>
                    <Link to='/' className='side-rail__link' aria-label={localize('Home')}>
                        <LabelPairedHouseBlankSmRegularIcon />
                        <span className='side-rail__label'>{localize('Home')}</span>
                    </Link>
                </div>
                {dashboard && (
                    <div className='side-rail__item'>
                        <Tooltip
                            as='button'
                            type='button'
                            className={`side-rail__link${dashboard.is_ai_panel_open ? ' side-rail__link--active' : ''}`}
                            onClick={() => dashboard.toggleAIPanel()}
                            tooltipContent={localize('AI Architect')}
                            aria-label={localize('AI Architect')}
                            aria-expanded={dashboard.is_ai_panel_open}
                            aria-controls='ai-architect-panel'
                        >
                            <LabelPairedMessageLinesSmRegularIcon />
                            <span className='side-rail__label side-rail__label--wrap'>
                                {localize('AI Architect')}
                            </span>
                        </Tooltip>
                    </div>
                )}
            </div>
            <div className='side-rail__bottom'>
                <div className='side-rail__item'>
                    <Tooltip
                        as='button'
                        className='side-rail__link'
                        onClick={() => showModal('DesktopLanguagesModal')}
                        tooltipContent={localize('Language')}
                        aria-label={`${localize('Change language')} - ${localize('Current language')}: ${currentLang}`}
                        aria-expanded='false'
                        aria-haspopup='dialog'
                    >
                        <LabelPairedGlobeSmRegularIcon />
                        <span className='side-rail__label'>{localize('Language')}</span>
                    </Tooltip>
                </div>
                <div className='side-rail__item'>
                    <Tooltip
                        as='button'
                        className='side-rail__link'
                        tooltipContent={localize('Change theme')}
                        onClick={toggleTheme}
                    >
                        {is_dark_mode_on ? <LegacyThemeDarkIcon /> : <LegacyThemeLightIcon />}
                        <span className='side-rail__label'>{localize('Theme')}</span>
                    </Tooltip>
                </div>
            </div>
            {isModalOpenFor('DesktopLanguagesModal') && (
                <DesktopLanguagesModal
                    headerTitle={localize('Select Language')}
                    isModalOpen
                    languages={LANGUAGES}
                    onClose={hideModal}
                    onLanguageSwitch={code => {
                        try {
                            switchLanguage(code);
                            hideModal();
                            // Blockly lives outside React, so a full reload is needed to re-render it.
                            window.location.replace(getActiveTabUrl());
                        } catch (error) {
                            console.error('Failed to switch language:', error);
                            hideModal();
                        }
                    }}
                    selectedLanguage={currentLang}
                />
            )}
        </nav>
    );
});

export default SideRail;
