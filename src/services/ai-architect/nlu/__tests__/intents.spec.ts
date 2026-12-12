import { parseStrategy } from '../parser';

describe('architect intent detection', () => {
    it.each([
        ['list the blocks you have', 'list_blocks'],
        ['what blocks are available?', 'list_blocks'],
        ['show me the block library', 'list_blocks'],
        ['explain the last_digit block', 'explain_block'],
        ['what does the sma_statement block do?', 'explain_block'],
        ['show me the entry digit block', 'explain_block'],
        ['register a block called Seven Gate for when the last digit is 7', 'define_block'],
        ['add a logic block for 3 consecutive even digits', 'define_block'],
        ['define a condition block for profit at least 5', 'define_block'],
        ['list all contract types', 'list_contracts'],
        ['what contracts can you trade?', 'list_contracts'],
        ['show me the contract catalog', 'list_contracts'],
        ['explain the Even contract', 'explain_contract'],
        ['how does Touch work', 'explain_contract'],
        ['what does the no touch contract need?', 'explain_contract'],
        ['build a bot that trades Even on Volatility 75', 'build'],
        ['build a bot that uses logic blocks', 'build'],
        ['explain this bot', 'explain'],
        ['stop the bot', 'stop'],
    ] as const)('%s -> %s', (text, intent) => {
        expect(parseStrategy(text).intent).toBe(intent);
    });
});
