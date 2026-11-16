<?php

use Illuminate\Support\Facades\Route;
use NuLaunchpad\Http\Controllers\Agent\AgentOperationController;
use NuLaunchpad\Http\Controllers\Admin\AgentDiscoveryController;
use NuLaunchpad\Http\Controllers\Admin\LaunchpadServiceController;

Route::get('/services', [LaunchpadServiceController::class, 'index']);
Route::post('/agent/discover', AgentDiscoveryController::class);
Route::post('/services', [LaunchpadServiceController::class, 'store']);
Route::put('/services/{service}', [LaunchpadServiceController::class, 'update']);
Route::delete('/services/{service}', [LaunchpadServiceController::class, 'destroy']);
Route::post('/operations/{publicId}/acknowledge', [AgentOperationController::class, 'acknowledge']);
