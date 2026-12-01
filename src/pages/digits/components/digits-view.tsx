import { DigitBubbles } from './digit-bubbles';
import { SymbolCard } from './symbol-card';
import { TradePanel } from './trade-panel';
import { isDigitMode } from '../lib/contract-modes';
import type { TDigitsTrading } from '../hooks/use-digits-trading';

export const DigitsView = (props: TDigitsTrading & { currency: string }) => {
    const {
        isConnected,
        isAuthorized,
        isLoading,
        contractsAvailable,
        currency,
        symbols,
        activeSymbol,
        selectSymbol,
        currentTick,
        lastDigit,
        digitStats,
        pipSize,
        tickDirection,
        tradeType,
        setTradeType,
        contractMode,
        selectedDigit,
        setSelectedDigit,
        stake,
        setStake,
        duration,
        setDuration,
        durationLimits,
        proposals,
        buyContract,
        buyingMode,
        buyResult,
        buyError,
        clearBuyResult,
    } = props;

    const tick_key = currentTick ? `${currentTick.symbol}:${currentTick.epoch}:${currentTick.quote}` : null;

    return (
        <main className='digits'>
            <div className='digits__inner'>
                {isLoading ? (
                    <>
                        <div className='digits-skeleton digits-skeleton--symbol' />
                        <div className='digits-skeleton digits-skeleton--bubbles' />
                        <div className='digits-skeleton digits-skeleton--panel' />
                    </>
                ) : (
                    <>
                        <SymbolCard
                            symbols={symbols}
                            activeSymbol={activeSymbol}
                            onSymbolChange={selectSymbol}
                            quote={currentTick?.quote ?? null}
                            pipSize={pipSize}
                            tickDirection={tickDirection}
                            isConnected={isConnected}
                        />

                        <DigitBubbles
                            digitStats={digitStats}
                            selectedDigit={selectedDigit}
                            onDigitSelect={setSelectedDigit}
                            lastDigit={lastDigit}
                            tickKey={tick_key}
                            digitSelectable={isDigitMode(contractMode)}
                        />

                        {!contractsAvailable && (
                            <p className='digits__notice'>
                                Digit trading is not available for the selected symbol. Choose another market.
                            </p>
                        )}

                        <TradePanel
                            tradeType={tradeType}
                            onTradeTypeChange={setTradeType}
                            contractMode={contractMode}
                            proposals={proposals}
                            selectedDigit={selectedDigit}
                            isConnected={isConnected}
                            isAuthenticated={isAuthorized}
                            currency={currency}
                            stake={stake}
                            onStakeChange={setStake}
                            duration={duration}
                            onDurationChange={setDuration}
                            durationLimits={durationLimits}
                            onBuy={buyContract}
                            buyingMode={buyingMode}
                            buyResult={buyResult}
                            buyError={buyError}
                            onClearBuyResult={clearBuyResult}
                        />
                    </>
                )}
            </div>
        </main>
    );
};
