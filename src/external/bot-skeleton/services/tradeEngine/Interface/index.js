import { getAiBlockSpec } from '@/services/ai-architect/blocks/custom-block-engine';
import { getAiHandler } from '@/services/ai-architect/blocks/handlers';
import TradeEngine from '../trade';
import getBotInterface from './BotInterface';
import getTicksInterface from './TicksInterface';
import getToolsInterface from './ToolsInterface';

const sleep = (observer, arg = 1) => {
    return new Promise(
        r =>
            // eslint-disable-next-line no-promise-executor-return
            setTimeout(() => {
                r();
                setTimeout(() => observer.emit('CONTINUE'), 0);
            }, arg * 1000),
        () => {}
    );
};

const Interface = $scope => {
    const tradeEngine = new TradeEngine($scope);
    const { observer } = $scope;
    // Generated AI blocks call Bot.aiBlock(type, params); the handler decides
    // what the block does with the live trade engine.
    const aiBlock = (type, params) => {
        // Generated code passes the block type (ai_*), while handlers are
        // keyed by their short handler name; resolve through the block spec.
        const handler = getAiHandler(getAiBlockSpec(type)?.handler ?? type) || getAiHandler(String(type).replace(/^ai_/, ''));
        if (!handler) throw new Error(`AI block "${type}" is not available in this build.`);
        return handler(tradeEngine, params && typeof params === 'object' ? params : {});
    };
    const getInterface = () => {
        return {
            ...getBotInterface(tradeEngine),
            ...getToolsInterface(tradeEngine),
            getTicksInterface: getTicksInterface(tradeEngine),
            aiBlock,
            watch: (...args) => tradeEngine.watch(...args),
            sleep: (...args) => sleep(observer, ...args),
            alert: (...args) => alert(...args), // eslint-disable-line no-alert
            prompt: (...args) => prompt(...args), // eslint-disable-line no-alert
            console: {
                log(...args) {
                    // eslint-disable-next-line no-console
                    console.log(new Date().toLocaleTimeString(), ...args);
                },
            },
        };
    };
    return { tradeEngine, observer, getInterface };
};

export default Interface;
