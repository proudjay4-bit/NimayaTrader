import { useSyncExternalStore } from 'react';
import { scanAnalyser } from '@/services/digit-analyser/scan-controller';
 
export const useScanAnalyser = () => useSyncExternalStore(scanAnalyser.subscribe, scanAnalyser.getState);