import { observer } from 'mobx-react-lite';
import { Link } from 'react-router';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useApiBase } from '@/hooks/useApiBase';
import { useLogout } from '@/hooks/useLogout';
import useModalManager from '@/hooks/useModalManager';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import { useStore } from '@/hooks/useStore';
import { getActiveTabUrl } from '@/utils/getActiveTabUrl';
import { OFFERED_LANGUAGES } from '@/utils/offered-languages';
import { requestDtraderPanel, TDtraderPanel } from '@/utils/dtrader-panels';
import {
    LabelPairedGlobeSmRegularIcon,
    LabelPairedHouseBlankSmRegularIcon,
    LabelPairedLifeRingSmRegularIcon,
    LabelPairedMessageLinesSmRegularIcon,
    LabelPairedRightFromBracketSmRegularIcon,
    StandaloneClockThreeRegularIcon,
    StandaloneFileRegularIcon,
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
    const { activeLoginid } = useApiBase();
    const handleLogout = useLogout();

    const openDtraderPanel = (panel: TDtraderPanel) => {
        dashboard?.setActiveTab(DBOT_TABS.DTRADER);
        requestDtraderPanel(panel);
    };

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
                <div className='side-rail__item'>
                    <Tooltip
                        as='button'
                        type='button'
                        className='side-rail__link'
                        onClick={() => openDtraderPanel('positions')}
                        tooltipContent={localize('Positions')}
                        aria-label={localize('Positions')}
                    >
                        <StandaloneClockThreeRegularIcon />
                        <span className='side-rail__label'>{localize('Positions')}</span>
                    </Tooltip>
                </div>
                <div className='side-rail__item'>
                    <Tooltip
                        as='button'
                        type='button'
                        className='side-rail__link'
                        onClick={() => openDtraderPanel('reports')}
                        tooltipContent={localize('Reports')}
                        aria-label={localize('Reports')}
                    >
                        <StandaloneFileRegularIcon />
                        <span className='side-rail__label'>{localize('Reports')}</span>
                    </Tooltip>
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
                        onClick={() =>
                            window.open('https://trade.deriv.com/help-centre', '_blank', 'noopener,noreferrer')
                        }
                        tooltipContent={localize('Help')}
                        aria-label={localize('Help')}
                    >
                        <LabelPairedLifeRingSmRegularIcon />
                        <span className='side-rail__label'>{localize('Help')}</span>
                    </Tooltip>
                </div>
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
                {activeLoginid && (
                    <div className='side-rail__item'>
                        <Tooltip
                            as='button'
                            type='button'
                            className='side-rail__link'
                            onClick={handleLogout}
                            tooltipContent={localize('Log out')}
                            aria-label={localize('Log out')}
                        >
                            <LabelPairedRightFromBracketSmRegularIcon />
                            <span className='side-rail__label'>{localize('Log out')}</span>
                        </Tooltip>
                    </div>
                )}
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
