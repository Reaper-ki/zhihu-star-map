@echo off
chcp 65001 >nul
title 知乎星图 · 启动器
cd /d %~dp0

echo.
echo  ============================================
echo    知乎星图 · 启动器
echo  ============================================
echo.

REM ---- 检查依赖 ----
if not exist "backend\node_modules" (
  echo [1/3] 安装后端依赖...
  call npm --prefix backend install || goto :fail
) else (
  echo [1/3] 后端依赖已就绪
)

if not exist "frontend\node_modules" (
  echo [2/3] 安装前端依赖...
  call npm --prefix frontend install || goto :fail
) else (
  echo [2/3] 前端依赖已就绪
)

REM ---- 初始化数据库 ----
echo [3/3] 初始化数据库...
call npm --prefix backend run migrate

echo.
echo  正在启动服务...
echo    后端 http://localhost:3001
echo    前端 http://localhost:5173
echo.

start "知乎星图 · 后端 3001" cmd /k "cd /d "%~dp0backend" && npm run dev"
start "知乎星图 · 前端 5173" cmd /k "cd /d "%~dp0frontend" && npm run dev"

timeout /t 6 >nul
start "" "http://localhost:5173"

echo 已打开浏览器。如窗口异常请手动访问 http://localhost:5173
goto :eof

:fail
echo.
echo 安装失败，请检查 Node.js 环境（需要 Node.js 22.5 以上）。
pause
exit /b 1
