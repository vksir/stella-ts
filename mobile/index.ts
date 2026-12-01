import { registerRootComponent } from "expo";

import App from "./App";

// registerRootComponent 调 AppRegistry.registerComponent('main', () => App)，
// 无论跑在 Expo Go、development build 还是原生包里都走同一入口。
registerRootComponent(App);
