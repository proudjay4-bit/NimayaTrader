import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import { contractStatus, error as notifyError, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

let delayIndex = 0;
let purchase_reference;

// The broker applies its minimum to every contract, so a cycle stake split
// into smaller shares must keep each share valid.
const MIN_CONTRACT_STAKE = 0.35;

const ensureMinimumStake = (amounts, total, label) => {
    const smallest = Math.min(...amounts);
    if (Number.isFinite(smallest) && smallest >= MIN_CONTRACT_STAKE) return;
    throw new RangeError(
        `Stake ${total.toFixed(2)} split into ${label} gives ${smallest.toFixed(
            2
        )} each, below the ${MIN_CONTRACT_STAKE.toFixed(2)} broker minimum. Raise the stake or reduce the size.`
    );
};

export default Engine =>
    class Purchase extends Engine {
        purchase(contract_type) {
            // Prevent calling purchase twice
            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            const onSuccess = response => {
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.trackContract(buy.contract_id);
                this.store.dispatch(purchaseSuccessful());

                if (this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase();
                }

                delayIndex = 0;
                log(LogTypes.PURCHASE, { transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo.loginid,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);

                const action = () => api_base.api.send({ buy: id, price: askPrice });

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (!this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(onSuccess);
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to resubscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    delayIndex++
                ).then(onSuccess);
            }
            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);
            const action = () => api_base.api.send(trade_option);

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (!this.options.timeMachineEnabled) {
                return doUntilDone(action).then(onSuccess);
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                delayIndex++
            ).then(onSuccess);
        }
        getPurchaseReference = () => purchase_reference;
        regeneratePurchaseReference = () => {
            purchase_reference = getUUID();
        };

        // Several contracts can be open in one cycle (dual / bulk AI blocks).
        // The engine tracks every contract it bought so the after-purchase
        // phase waits for all of them to settle.
        trackContract(contract_id) {
            if (!this.expectedContractIds) this.expectedContractIds = new Set();
            this.expectedContractIds.add(String(contract_id));
            this.contractId = contract_id;
        }

        buildAiBuy(leg, amount) {
            const trade_option = {
                ...this.tradeOptions,
                amount,
                prediction: leg.prediction,
                barrierOffset: leg.barrier,
                secondBarrierOffset: leg.barrier2,
            };
            return { buy: tradeOptionToBuy(leg.contract_type, trade_option), contract_type: leg.contract_type };
        }

        async sendAiBuys(orders) {
            if (this.store.getState().scope !== BEFORE_PURCHASE) return [];
            if (!Array.isArray(orders) || orders.length === 0) return [];
            if (this.is_proposal_subscription_required) {
                throw new Error(
                    'Buying several contracts together needs a stake-based trade definition; payout-based blocks are not supported.'
                );
            }
            this.isSold = false;
            contractStatus({ id: 'contract.purchase_sent', data: this.tradeOptions.amount });
            const placed = [];
            try {
                // Every leg is a direct buy (amount + parameters, no proposal id).
                // The whole batch is dispatched at once so the broker books it on
                // a single tick: identical entry and exit points for each contract.
                const results = await Promise.allSettled(
                    orders.map(order => doUntilDone(() => api_base.api.send(order.buy)))
                );
                orders.forEach((order, index) => {
                    const result = results[index];
                    const purchased = result.status === 'fulfilled' ? result.value?.buy : null;
                    if (!purchased?.contract_id) return;
                    this.trackContract(purchased.contract_id);
                    placed.push(purchased);
                    contractStatus({
                        id: 'contract.purchase_received',
                        data: purchased.transaction_id,
                        buy: purchased,
                    });
                    log(LogTypes.PURCHASE, { transaction_id: purchased.transaction_id });
                    info({
                        accountID: this.accountInfo.loginid,
                        totalRuns: this.updateAndReturnTotalRuns(),
                        transaction_ids: { buy: purchased.transaction_id },
                        contract_type: order.contract_type,
                        buy_price: purchased.buy_price,
                    });
                });
                if (!placed.length) {
                    const rejection = results.find(result => result.status === 'rejected');
                    const reason = rejection && rejection.status === 'rejected' ? rejection.reason : null;
                    // The API rejects with { error: { code, message } }, which is
                    // not an Error instance; surface that reason instead of
                    // hiding it behind a generic sentence.
                    const broker = reason && reason.error ? reason.error : reason;
                    const code = typeof broker?.code === 'string' ? broker.code : '';
                    const detail =
                        typeof broker?.message === 'string' && broker.message ? broker.message : code;
                    throw new Error(
                        detail
                            ? `${detail}${code && !detail.includes(code) ? ` (${code})` : ''}`
                            : 'The broker did not confirm the purchased contract.'
                    );
                } else if (placed.length < orders.length) {
                    notifyError(
                        `AI purchase | only ${placed.length} of ${orders.length} contracts were confirmed by the broker.`
                    );
                }
            } finally {
                // Move to the during-purchase phase once at least one contract exists.
                if (placed.length) this.store.dispatch(purchaseSuccessful());
            }
            return placed;
        }

        async purchaseMultiple(legs, split) {
            if (!Array.isArray(legs) || legs.length !== 2) {
                throw new RangeError('Two contract legs are required.');
            }
            const total = Number(this.tradeOptions?.amount);
            const share = Math.min(90, Math.max(10, Number(split))) / 100;
            const first = Math.round(total * share * 100) / 100;
            const amounts = [first, Math.round((total - first) * 100) / 100];
            ensureMinimumStake(amounts, total, 'each contract');
            return this.sendAiBuys(legs.map((leg, index) => this.buildAiBuy(leg, amounts[index])));
        }

        async purchaseBulk(contract_type, count, prediction, barrier, barrier2) {
            const copies = Math.floor(Number(count));
            if (!Number.isInteger(copies) || copies < 1 || copies > 50) {
                throw new RangeError('Bulk size must be a whole number from 1 to 50.');
            }
            const total = Number(this.tradeOptions?.amount);
            const share = Math.round((total / copies) * 100) / 100;
            ensureMinimumStake(Array.from({ length: copies }, () => share), total, `${copies} contracts`);
            const leg = { contract_type, prediction, barrier, barrier2 };
            return this.sendAiBuys(Array.from({ length: copies }, () => this.buildAiBuy(leg, share)));
        }
    };
