import type { CapacitorConfig } from '@capacitor/cli';
// appId keeps the former WaiverLedger identifier on purpose: changing it
// would make Android treat WaiverDesk as a different app and orphan data.
const config: CapacitorConfig = { appId: 'com.adventurer.waiverledger', appName: 'WaiverDesk', webDir: 'dist' };
export default config;
