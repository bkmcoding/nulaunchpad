<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('ext_nulaunchpad_agent_actions', function (Blueprint $table) {
            $table->id();
            $table->uuid('public_id')->unique();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->unsignedBigInteger('catalog_service_id')->nullable();
            $table->string('agent_service_id', 64);
            $table->string('action', 8);
            $table->string('agent_key_id', 64);
            $table->uuid('idempotency_key')->unique();
            $table->uuid('request_id');
            $table->string('claim_token', 64)->nullable();
            $table->timestamp('claim_expires_at')->nullable();
            $table->timestamp('dispatch_started_at')->nullable();
            $table->string('agent_operation_id', 64)->nullable();
            $table->string('state', 16);
            $table->unsignedSmallInteger('http_status')->nullable();
            $table->string('error_code', 64)->nullable();
            $table->text('message')->nullable();
            $table->timestamp('acknowledged_at')->nullable();
            $table->unsignedBigInteger('acknowledged_by')->nullable();
            $table->timestamp('finished_at')->nullable();
            $table->timestamps();

            $table->index(['catalog_service_id', 'state']);
            $table->index(['agent_key_id', 'state']);
            $table->index(['state', 'claim_expires_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_nulaunchpad_agent_actions');
    }
};
