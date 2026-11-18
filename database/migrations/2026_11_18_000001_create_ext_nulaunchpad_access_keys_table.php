<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('ext_nulaunchpad_access_keys', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('service_id');
            $table->string('provider', 32);
            $table->string('account_id', 32);
            $table->string('app_id', 64);
            $table->string('external_id', 64);
            $table->string('policy_id', 64)->nullable();
            $table->string('client_id', 128)->nullable();
            $table->string('label', 100);
            $table->timestamp('expires_at')->nullable();
            $table->unsignedBigInteger('created_by')->nullable();
            $table->timestamp('revoked_at')->nullable();
            $table->timestamp('last_synced_at')->nullable();
            $table->timestamps();

            $table->foreign('service_id')
                ->references('id')
                ->on('ext_nulaunchpad_services')
                ->cascadeOnDelete();
            $table->index(['service_id', 'revoked_at']);
            $table->index(['provider', 'external_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_nulaunchpad_access_keys');
    }
};
