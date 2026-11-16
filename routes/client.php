<?php

use Illuminate\Support\Facades\Route;
use NuLaunchpad\Http\Controllers\Agent\AgentActionController;
use NuLaunchpad\Http\Controllers\Agent\AgentOperationController;
use NuLaunchpad\Http\Controllers\LaunchpadController;

Route::get('/services', [LaunchpadController::class, 'index']);
Route::post('/health/refresh', [LaunchpadController::class, 'health']);
Route::post('/services/{service}/action', [AgentActionController::class, 'store']);
Route::get('/operations/{publicId}', [AgentOperationController::class, 'show']);
