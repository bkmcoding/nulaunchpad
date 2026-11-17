<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('ext_nulaunchpad_services', function (Blueprint $table) {
            $table->text('api_key_ciphertext')->nullable()->after('api_auth_mode');
        });
    }

    public function down(): void
    {
        Schema::table('ext_nulaunchpad_services', function (Blueprint $table) {
            $table->dropColumn('api_key_ciphertext');
        });
    }
};
