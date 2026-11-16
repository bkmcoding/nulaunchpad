<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('ext_nulaunchpad_services', function (Blueprint $table) {
            $table->string('agent_service_id', 64)->nullable()->unique()->after('server_uuid');
        });
    }

    public function down(): void
    {
        Schema::table('ext_nulaunchpad_services', function (Blueprint $table) {
            $table->dropUnique(['agent_service_id']);
            $table->dropColumn('agent_service_id');
        });
    }
};
