<?php

namespace NuLaunchpad\Models;

use Illuminate\Database\Eloquent\Model;

class LiteLlmAccessKey extends Model
{
    protected $table = 'ext_nulaunchpad_litellm_keys';

    protected $fillable = [
        'service_id',
        'key_alias',
        'label',
        'models',
        'max_budget',
        'duration',
        'expires_at',
        'created_by',
        'revoked_at',
        'last_synced_at',
    ];

    protected $casts = [
        'models' => 'array',
        'max_budget' => 'decimal:6',
        'expires_at' => 'datetime',
        'revoked_at' => 'datetime',
        'last_synced_at' => 'datetime',
    ];
}
