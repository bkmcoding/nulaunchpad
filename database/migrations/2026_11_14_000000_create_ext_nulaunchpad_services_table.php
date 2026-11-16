<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('ext_nulaunchpad_services', function (Blueprint $table) {
            $table->id();
            $table->string('label', 100);
            $table->string('kind', 20)->default('link');
            $table->string('url', 2048)->nullable();
            $table->uuid('server_uuid')->nullable();
            $table->string('icon', 64)->nullable();
            $table->string('group_label', 100)->nullable();
            $table->unsignedSmallInteger('sort_order')->default(0);
            $table->boolean('is_visible')->default(true);
            $table->string('health_url', 2048)->nullable();
            $table->unsignedSmallInteger('health_expected_status')->nullable();
            $table->boolean('allow_private')->default(false);
            $table->timestamps();

            $table->index(['is_visible', 'sort_order']);
            $table->foreign('server_uuid')->references('uuid')->on('servers')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_nulaunchpad_services');
    }
};
