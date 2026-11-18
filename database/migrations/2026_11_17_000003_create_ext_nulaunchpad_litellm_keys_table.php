<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('ext_nulaunchpad_litellm_keys', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('service_id');
            $table->string('key_alias', 128)->unique();
            $table->string('label', 100);
            $table->json('models')->nullable();
            $table->decimal('max_budget', 14, 6)->nullable();
            $table->string('duration', 16)->nullable();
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
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_nulaunchpad_litellm_keys');
    }
};
