@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)" >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 24 或更新版本，然后重新运行安装程序。
  popd
  pause
  exit /b 1
)
echo 将为当前用户安装脉络并启用登录自启动。可用 npm run auto:off 关闭。
node scripts\skill.mjs
set "result=%errorlevel%"
popd
pause
exit /b %result%
