@echo off
rem Double-click to start WorldSim in its own window (local server on port 5179).
rem Keep the black window open while you use WorldSim; close it to stop.
title WorldSim
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found, so WorldSim cannot run locally.
  echo Install it from https://nodejs.org ^(LTS^), or use the online version that opens now.
  start "" "https://rdonegan5.github.io/World-Lab/"
  pause
  exit /b 1
)

if not exist "docs\worldsim_core.wasm" (
  where cargo >nul 2>nul
  if errorlevel 1 (
    echo docs\worldsim_core.wasm is missing and Rust is not installed to build it.
    echo Opening the online version instead.
    start "" "https://rdonegan5.github.io/World-Lab/"
    pause
    exit /b 1
  )
  echo Building the solver ^(first run only^)...
  pushd core
  cargo build --release --lib --target wasm32-unknown-unknown || (popd & pause & exit /b 1)
  popd
  copy /y "core\target\wasm32-unknown-unknown\release\worldsim_core.wasm" "docs\worldsim_core.wasm" >nul
)

node tools\serve.mjs 5179 --open
if errorlevel 1 pause
