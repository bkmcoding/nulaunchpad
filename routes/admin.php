<?php

use Illuminate\Support\Facades\Route;
use NuLaunchpad\Http\Controllers\Agent\AgentOperationController;
use NuLaunchpad\Http\Controllers\Admin\AgentDiscoveryController;
use NuLaunchpad\Http\Controllers\Admin\AccessKeyController;
use NuLaunchpad\Http\Controllers\Admin\AgentMetricsController;
use NuLaunchpad\Http\Controllers\Admin\AgentRuntimeController;
use NuLaunchpad\Http\Controllers\Admin\LaunchpadServiceController;
use NuLaunchpad\Http\Controllers\Admin\LiteLlmController;
use NuLaunchpad\Http\Controllers\Admin\LiteLlmKeyController;
use NuLaunchpad\Http\Controllers\Admin\LiteLlmModelMapController;
use NuLaunchpad\Http\Controllers\Admin\LmStudioModelControlController;
use NuLaunchpad\Http\Controllers\Admin\LmStudioModelsController;
use NuLaunchpad\Http\Controllers\Admin\ServiceHealthController;

Route::get('/services', [LaunchpadServiceController::class, 'index']);
Route::get('/services/{service}/litellm', LiteLlmController::class);
Route::get('/services/{service}/model-map', LiteLlmModelMapController::class);
Route::get('/services/{service}/lmstudio-models', LmStudioModelsController::class);
Route::post('/services/{service}/lmstudio-models/load', [LmStudioModelControlController::class, 'load']);
Route::post('/services/{service}/lmstudio-models/unload', [LmStudioModelControlController::class, 'unload']);
Route::post('/services/{service}/lmstudio-models/estimate', [LmStudioModelControlController::class, 'estimate']);
Route::get('/services/{service}/lmstudio-models/operations/{operation}', [LmStudioModelControlController::class, 'operation']);
Route::get('/services/{service}/keys', [LiteLlmKeyController::class, 'index']);
Route::post('/services/{service}/keys', [LiteLlmKeyController::class, 'store']);
Route::delete('/services/{service}/keys/{alias}', [LiteLlmKeyController::class, 'destroy']);
Route::get('/services/{service}/access-keys', [AccessKeyController::class, 'index']);
Route::post('/services/{service}/access-keys', [AccessKeyController::class, 'store']);
Route::delete('/services/{service}/access-keys/{accessKey}', [AccessKeyController::class, 'destroy']);
Route::get('/agent/runtime', AgentRuntimeController::class);
Route::get('/agent/metrics', AgentMetricsController::class);
Route::post('/agent/discover', AgentDiscoveryController::class);
Route::post('/services/{service}/health', ServiceHealthController::class);
Route::post('/services', [LaunchpadServiceController::class, 'store']);
Route::put('/services/{service}', [LaunchpadServiceController::class, 'update']);
Route::delete('/services/{service}', [LaunchpadServiceController::class, 'destroy']);
Route::post('/operations/{publicId}/acknowledge', [AgentOperationController::class, 'acknowledge']);
