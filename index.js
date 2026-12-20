// dsh-skill-organizer · 宿主插件入口
// 只管理用户技能目录；系统/bundled/安装目录内的技能永远排除，不翻译、不排序、不隐藏、不改文件。
import { applyHostPlugin } from './lib/routes.js';

export const name = 'dsh-skill-organizer';
export const inject = ['webServer', 'skills'];

export function apply(ctx) {
  try {
    applyHostPlugin(ctx);
  } catch (error) {
    console.error('[dsh-skill-organizer] apply 失败', error);
  }
}
