import { useSyncExternalStore } from 'react';
import { resetAnalyser } from '@/services/digit-analyser/reset-controller';

export const useResetAnalyser = () => useSyncExternalStore(resetAnalyser.subscribe, resetAnalyser.getState);
