@echo off
setlocal
cd /d "%~dp0" || exit /b 1

set "BACKEND_PYTHON=python"
if exist ".venv\Scripts\python.exe" set "BACKEND_PYTHON=.venv\Scripts\python.exe"
if exist "venv\Scripts\python.exe" set "BACKEND_PYTHON=venv\Scripts\python.exe"

set "BACKEND_RELOAD="
if /i "%~1"=="--reload" set "BACKEND_RELOAD=--reload --reload-dir app"

echo ==============================================
echo  Starting HCROBOT Backend Server on port 8000
echo  Swagger UI: http://localhost:8000/docs
echo  ReDoc:      http://localhost:8000/redoc
echo ==============================================
"%BACKEND_PYTHON%" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 3 %BACKEND_RELOAD%
exit /b %errorlevel%
