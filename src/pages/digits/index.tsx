import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import { DigitsView } from './components/digits-view';
import { useDigitsTrading } from './hooks/use-digits-trading';
import './digits.scss';

const Digits = observer(() => {
    const { client } = useStore() ?? {};
    const currency = client?.currency ?? 'USD';
    const trading = useDigitsTrading({ currency });

    return <DigitsView {...trading} currency={currency} />;
});

export default Digits;
