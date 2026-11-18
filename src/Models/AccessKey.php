<?php

namespace NuLaunchpad\Models;

use Illuminate\Database\Eloquent\Model;

class AccessKey extends Model
{
    protected $table = 'ext_nulaunchpad_access_keys';

    protected $fillable = [
        'service_id',
        'provider',
        'account_id',
        'app_id',
        'external_id',
        'policy_id',
        'client_id',
        'label',
        'expires_at',
        'created_by',
        'revoked_at',
        'last_synced_at',
    ];

    protected $casts = [
        'expires_at' => 'datetime',
        'revoked_at' => 'datetime',
        'last_synced_at' => 'datetime',
    ];
}
