const path = require('path');

// Base Jest config for the vendored dtrader-template packages. Package-level
// configs spread this object and extend moduleNameMapper with their own
// scoped aliases (App/, Stores/, Modules/, ...).
const mocksDir = path.resolve(__dirname, '../../__mocks__');

module.exports = {
    clearMocks: true,
    collectCoverage: false,
    moduleDirectories: ['node_modules', path.join(__dirname, 'packages')],
    moduleFileExtensions: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'node'],
    moduleNameMapper: {
        '\\.(css|less|scss|sass)$': path.join(mocksDir, 'styleMock.js'),
        '\\.(gif|png|jpg|jpeg|svg|webp|ttf|eot|woff|woff2|mp3|wav)$': path.join(mocksDir, 'fileMock.js'),
        '^@deriv/(api|api-v2|components|core|reports|shared|stores|trader|utils)$': path.join(
            __dirname,
            'packages/$1/src'
        ),
    },
    preset: 'ts-jest',
    testEnvironment: 'jsdom',
    transform: {
        '^.+\\.(ts|tsx)$': 'ts-jest',
        '^.+\\.(js|jsx|mjs|cjs)$': 'babel-jest',
        '^.+\\.xml$': 'jest-transform-stub',
    },
    transformIgnorePatterns: ['/node_modules/'],
};
