import { getRoundedNumber } from '@/components/shared';
import { api_base } from '../../api/api-base';
import { contract as broadcastContract, contractStatus } from '../utils/broadcast';
import { openContractReceived, sell } from './state/actions';

export default Engine =>
    class OpenContract extends Engine {
        observeOpenContract() {
            if (!api_base.api) return;
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'proposal_open_contract') {
                    const contract = data.proposal_open_contract;

                    if (!contract || !this.expectedContractId(contract?.contract_id)) {
                        return;
                    }

                    const sold = Boolean(contract.is_sold);
                    this.setContractFlags(contract);

                    this.data.contract = contract;

                    broadcastContract({ accountID: api_base.account_info.loginid, ...contract });

                    if (sold) {
                        const contract_id = String(contract.contract_id);
                        // The same settlement may be pushed more than once.
                        if (this.settledContractIds?.has(contract_id)) return;
                        if (this.settledContractIds) this.settledContractIds.add(contract_id);
                        if (this.expectedContractIds) this.expectedContractIds.delete(contract_id);

                        this.updateTotals(contract);
                        contractStatus({
                            id: 'contract.sold',
                            data: contract.transaction_ids?.sell,
                            contract,
                        });

                        // A dual/bulk cycle waits for every bought contract to settle
                        // before the after-purchase stack runs.
                        const pending = this.expectedContractIds ? this.expectedContractIds.size : 0;
                        if (pending === 0) {
                            this.contractId = '';
                            clearTimeout(this.transaction_recovery_timeout);
                            if (this.afterPromise) {
                                this.afterPromise();
                            }
                            this.store.dispatch(sell());
                        }
                    } else {
                        this.store.dispatch(openContractReceived());
                    }
                }
            });
            api_base.pushSubscription(subscription);
        }

        waitForAfter() {
            return new Promise(resolve => {
                this.afterPromise = resolve;
            });
        }

        setContractFlags(contract) {
            const { is_expired, is_valid_to_sell, is_sold, entry_tick } = contract;

            this.isSold = Boolean(is_sold);
            this.isSellAvailable = !this.isSold && Boolean(is_valid_to_sell);
            this.isExpired = Boolean(is_expired);
            this.hasEntryTick = Boolean(entry_tick);
        }

        expectedContractId(contractId) {
            const id = String(contractId);
            if (this.expectedContractIds?.has(id)) return true;
            // In a multi-contract cycle, only the tracked ids belong to this bot.
            if (this.expectedContractIds?.size > 0) return false;
            return Boolean(this.contractId) && contractId === this.contractId;
        }

        getSellPrice() {
            const { bid_price: bidPrice, buy_price: buyPrice, currency } = this.data.contract;
            return getRoundedNumber(Number(bidPrice) - Number(buyPrice), currency);
        }
    };
