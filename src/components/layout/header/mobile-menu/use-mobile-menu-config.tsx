import { ComponentProps, ReactNode, useMemo } from 'react';
import { DBOT_TABS } from '@/constants/bot-contents';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import { useStore } from '@/hooks/useStore';
import RootStore from '@/stores/root-store';
import { requestDtraderPanel, TDtraderPanel } from '@/utils/dtrader-panels';
import {
    LabelPairedMessageLinesSmRegularIcon,
    StandaloneClockThreeRegularIcon,
    StandaloneFileRegularIcon,
} from '@deriv/quill-icons';
import { LegacyLogout1pxIcon, LegacyTheme1pxIcon } from '@deriv/quill-icons/Legacy';
import { useTranslations } from '@deriv-com/translations';
import { ToggleSwitch } from '@deriv-com/ui';

export type TSubmenuSection = 'accountSettings' | 'cashier' | 'reports';

// Menu items pass iconSize to Legacy icons; this wrapper drops it so the
// quill icon stays at the menu's 16px size.
const AiArchitectMenuIcon = ({ className }: { className?: string }) => (
    <LabelPairedMessageLinesSmRegularIcon className={className} width={16} height={16} />
);

//IconTypes
type TMenuConfig = {
    LeftComponent: React.ElementType;
    RightComponent?: ReactNode;
    as: 'a' | 'button';
    href?: string;
    label: ReactNode;
    onClick?: () => void;
    removeBorderBottom?: boolean;
    submenu?: TSubmenuSection;
    target?: ComponentProps<'a'>['target'];
    isActive?: boolean;
}[];

const useMobileMenuConfig = (
    client?: RootStore['client'],
    onLogout?: () => void,
    enableThemeToggle: boolean = true,
    onOpenAiArchitect?: () => void
) => {
    const { localize } = useTranslations();
    const { is_dark_mode_on, toggleTheme } = useThemeSwitcher();
    const { dashboard } = useStore() ?? {};

    const openDtraderPanel = (panel: TDtraderPanel) => {
        dashboard?.setActiveTab(DBOT_TABS.DTRADER);
        requestDtraderPanel(panel);
    };

    const menuConfig = useMemo((): TMenuConfig[] => {

        return [
            [
                {
                    as: 'button',
                    label: localize('Positions'),
                    LeftComponent: StandaloneClockThreeRegularIcon,
                    onClick: () => openDtraderPanel('positions'),
                },
                {
                    as: 'button',
                    label: localize('Reports'),
                    LeftComponent: StandaloneFileRegularIcon,
                    onClick: () => openDtraderPanel('reports'),
                },
                // ========================================
                // CUSTOM MENU ITEMS PLACEHOLDER
                // ========================================
                //
                // Add your custom menu items here.
                //
                // EXAMPLE:
                // {
                //     as: 'a',
                //     label: localize('Your Page'),
                //     LeftComponent: YourIcon,
                //     href: '/your-page',
                // },
                //
                // For desktop menu items, see:
                // src/components/layout/header/header-config.tsx

                onOpenAiArchitect && {
                    as: 'button',
                    label: localize('AI Architect'),
                    LeftComponent: AiArchitectMenuIcon,
                    onClick: onOpenAiArchitect,
                },

                // Conditionally include theme toggle based on brand config
                enableThemeToggle && {
                    as: 'button',
                    label: localize('Dark theme'),
                    LeftComponent: LegacyTheme1pxIcon,
                    RightComponent: <ToggleSwitch value={is_dark_mode_on} onChange={toggleTheme} />,
                },
            ].filter(Boolean) as TMenuConfig,
            [
                client?.is_logged_in &&
                    onLogout && {
                        as: 'button',
                        label: localize('Log out'),
                        LeftComponent: LegacyLogout1pxIcon,
                        onClick: onLogout,
                        removeBorderBottom: true,
                    },
            ].filter(Boolean) as TMenuConfig,
        ].filter(section => section.length > 0);
    }, [
        client,
        onLogout,
        is_dark_mode_on,
        toggleTheme,
        localize,
        enableThemeToggle, // [AI] Added to recalculate menu when theme toggle config changes
        onOpenAiArchitect,
    ]);

    // [AI] Check if menu has any items to determine if mobile menu should be shown
    const hasMenuItems = menuConfig.some(section => section.length > 0);
    // [/AI]

    return {
        config: menuConfig,
        // [AI] Return flag indicating if menu has any items
        hasMenuItems,
        // [/AI]
    };
};

export default useMobileMenuConfig;
