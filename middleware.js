// 网页入口只留 4710（Andy 12-06「后台客户端没必要这么多入口」「保留4710」）：
// 4610 只做后台接口，浏览器打开页面一律跳到 4710 的同一路径；接口、文件、Next 静态资源照常。
import { NextResponse } from 'next/server';

export function middleware(req) {
  const ui = process.env.IC_UI_URL || '';
  const u = req.nextUrl;
  const target = ui || (u.protocol + '//' + u.hostname + ':4710');
  return NextResponse.redirect(target + u.pathname + u.search, 302);
}

export const config = {
  // 只拦页面：/api、/files、/samples、/ws、/_next 和带扩展名的静态文件都放行
  matcher: ['/((?!api|files|samples|ws|_next|.*\\..*).*)'],
};
