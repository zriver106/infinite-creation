// 全屏插入镜开关（Andy 12-13「类似的镜头都要不得」：全屏系统面板、手机界面、纸面插入镜先止住新增，第五批改成叠在实拍画面上）。
// 默认关：不再自动把「插入：…」标成插入镜、审片重出不再把屏幕插入改写成插入镜、分镜检查不再提醒拆、拆插入镜接口拒绝。
// 已有的插入镜照旧出片。要临时打开：config.json 里 screenInsert.split = true。
// 认人（identity）硬项开关也放这里：clipQa.identityHard = true 时认人没过不选用（总导 12-13 定，上线先关）。
import { loadConfig } from './config.js';

const cfgOf = (cfg) => { try { return cfg || loadConfig() || {}; } catch { return {}; } };
export const screenInsertOn = (cfg) => { const c = cfgOf(cfg); return !!(c.screenInsert && c.screenInsert.split === true); };
export const identityHardOn = (cfg) => { const c = cfgOf(cfg); return !!(c.clipQa && c.clipQa.identityHard === true); };
