import React from 'react';

import { Flyout } from '@deriv/components';
import { observer, useStore } from '@deriv/stores';
import { Localize } from '@deriv-com/translations';

import { PositionsDrawerContent, PositionsDrawerFooter } from './PositionsDrawer';

// Embedded in the host app: navigation, language and theme live in the host
// chrome, so the trader only renders the positions flyout the host opens.
const Sidebar = observer(() => {
    const { ui } = useStore();
    const { active_sidebar_flyout, closeSidebarFlyout } = ui;

    return (
        <Flyout
            is_open={active_sidebar_flyout === 'positions'}
            onClose={closeSidebarFlyout}
            title={<Localize i18n_default_text='Open positions' />}
            footer_content={<PositionsDrawerFooter />}
        >
            <PositionsDrawerContent />
        </Flyout>
    );
});

export default Sidebar;
