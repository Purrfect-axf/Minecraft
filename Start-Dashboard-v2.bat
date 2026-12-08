@echo off
setlocal EnableExtensions

cd /d "%~dp0"
title Minecraft Server Dashboard v2

echo ===================================================
echo   Minecraft Server Dashboard v2 (Bun + Hono + WS)
echo ===================================================
echo.

bun --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Bun runtime was not found in PATH.
    echo Please install Bun from https://bun.sh and try again.
    pause
    exit /b 1
)

set "HAS_ENV_PASSWORD="
if exist ".env" (
    for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
        call :PARSE_ENV_LINE "%%A" "%%B"
    )
    findstr /r /c:"^DASHBOARD_PASSWORD=." ".env" >nul 2>&1
    if not errorlevel 1 set "HAS_ENV_PASSWORD=1"
)

if not defined PORT set "PORT=3090"
if not defined AUTO_UPDATE_ON_START set "AUTO_UPDATE_ON_START=1"

if defined DASHBOARD_PASSWORD goto :CHECK_HOST
if defined HAS_ENV_PASSWORD goto :CHECK_HOST
set /p "DASHBOARD_PASSWORD=Enter Dashboard Password: "
if not defined DASHBOARD_PASSWORD (
    echo [ERROR] DASHBOARD_PASSWORD is required.
    pause
    exit /b 1
)

:CHECK_HOST
if defined HOST goto :SETUP_FILES
echo Select network bind mode:
echo   [1] Localhost only (127.0.0.1) - Recommended
echo   [2] LAN / Radmin VPN (0.0.0.0)
echo.
set /p "BIND_CHOICE=Choose mode (1 or 2, default 1): "
if "%BIND_CHOICE%"=="2" (
    set "HOST=0.0.0.0"
) else (
    set "HOST=127.0.0.1"
)

:SETUP_FILES
if not exist "node_modules" (
    echo [Setup] Installing dependencies for first run...
    bun install --frozen-lockfile
    if errorlevel 1 (
        echo [ERROR] Failed to install dependencies.
        pause
        exit /b 1
    )
)

if "%AUTO_UPDATE_ON_START%"=="0" goto :ENSURE_BUILD
if not exist ".git" goto :ENSURE_BUILD
git --version >nul 2>&1
if errorlevel 1 goto :ENSURE_BUILD

set "GIT_BRANCH="
for /f "usebackq delims=" %%B in (`git rev-parse --abbrev-ref HEAD 2^>nul`) do set "GIT_BRANCH=%%B"
if "%GIT_BRANCH%"=="" goto :ENSURE_BUILD
if "%GIT_BRANCH%"=="HEAD" goto :ENSURE_BUILD

set "GIT_REMOTE="
for /f "usebackq delims=" %%R in (`git config --get remote.origin.url 2^>nul`) do set "GIT_REMOTE=%%R"
if "%GIT_REMOTE%"=="" goto :ENSURE_BUILD

echo [Auto-Update] Checking origin/%GIT_BRANCH% ...
git fetch --quiet origin "%GIT_BRANCH%" >nul 2>&1
if errorlevel 1 (
    echo [Auto-Update] Offline or remote unavailable. Starting current version.
    goto :ENSURE_BUILD
)

set "BEHIND_COUNT=0"
for /f "usebackq delims=" %%C in (`git rev-list --count "HEAD..origin/%GIT_BRANCH%" 2^>nul`) do set "BEHIND_COUNT=%%C"
if "%BEHIND_COUNT%"=="0" goto :ENSURE_BUILD

set "DIRTY_FOUND="
for /f "usebackq delims=" %%D in (`git status --porcelain 2^>nul`) do (
    call :CHECK_DIRTY_LINE "%%D"
)
if defined DIRTY_FOUND (
    echo [Auto-Update] Local uncommitted changes found. Skipping pull.
    goto :ENSURE_BUILD
)

set "PREV_COMMIT="
for /f "usebackq delims=" %%H in (`git rev-parse HEAD 2^>nul`) do set "PREV_COMMIT=%%H"

echo [Auto-Update] Pulling %BEHIND_COUNT% new commit(s)...
git pull --ff-only origin "%GIT_BRANCH%"
if errorlevel 1 (
    echo [Auto-Update] git pull failed. Continuing with current version.
    goto :ENSURE_BUILD
)

if defined PREV_COMMIT (
    git diff --name-only "%PREV_COMMIT%" HEAD | findstr /r "^package\.json$ ^bun\.lock$ ^bun\.lockb$" >nul 2>&1
    if not errorlevel 1 (
        echo [Auto-Update] Updating dependencies...
        bun install --frozen-lockfile
        if errorlevel 1 goto :ROLLBACK_PRE_UPDATE
    )
)

echo [Auto-Update] Rebuilding client assets...
bun run build
if not errorlevel 1 (
    echo [Auto-Update] Update completed.
    goto :ENSURE_BUILD
)

:ROLLBACK_PRE_UPDATE
if defined PREV_COMMIT (
    echo [Auto-Update] Build or install failed. Rolling back to %PREV_COMMIT%...
    git reset --hard "%PREV_COMMIT%" >nul 2>&1
)

:ENSURE_BUILD
if not exist "dist\client\index.html" (
    echo [Setup] Building client assets...
    bun run build
    if errorlevel 1 (
        echo [ERROR] Frontend build failed.
        pause
        exit /b 1
    )
)

set "OPEN_BROWSER=1"

:RUN_LOOP
echo.
echo Starting server on http://%HOST%:%PORT% ...
echo (Closing this window will NOT stop running Minecraft servers.)
echo.

if "%OPEN_BROWSER%"=="1" (
    if not "%MC_DASHBOARD_NO_BROWSER%"=="1" (
        start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:%PORT%"
    )
    set "OPEN_BROWSER=0"
)

bun run start
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="42" (
    echo.
    echo [Auto-Update] Restarting dashboard with new version in 2 seconds...
    timeout /t 2 /nobreak >nul
    goto :RUN_LOOP
)

echo.
echo Dashboard stopped (exit code %EXIT_CODE%).
pause
exit /b %EXIT_CODE%

:PARSE_ENV_LINE
set "ENV_KEY=%~1"
if "%ENV_KEY%"=="" goto :eof
if "%ENV_KEY:~0,1%"=="#" goto :eof
if /i "%ENV_KEY%"=="PORT" if not defined PORT set "PORT=%~2"
if /i "%ENV_KEY%"=="HOST" if not defined HOST set "HOST=%~2"
if /i "%ENV_KEY%"=="AUTO_UPDATE_ON_START" if not defined AUTO_UPDATE_ON_START set "AUTO_UPDATE_ON_START=%~2"
goto :eof

:CHECK_DIRTY_LINE
set "GIT_LINE=%~1"
if "%GIT_LINE%"=="" goto :eof
if not "%GIT_LINE:~0,3%"=="?? " set "DIRTY_FOUND=1"
goto :eof
