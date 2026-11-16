<?php

namespace NuLaunchpad\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

class LaunchpadService extends Model
{
    protected $table = 'ext_nulaunchpad_services';

    protected $fillable = [
        'label',
        'kind',
        'url',
        'server_uuid',
        'agent_service_id',
        'icon',
        'group_label',
        'sort_order',
        'is_visible',
        'health_url',
        'health_expected_status',
        'allow_private',
    ];

    protected $casts = [
        'sort_order' => 'integer',
        'is_visible' => 'boolean',
        'health_expected_status' => 'integer',
        'allow_private' => 'boolean',
        'agent_service_id' => 'string',
    ];

    public function scopeVisible(Builder $query): Builder
    {
        return $query->where('is_visible', true);
    }
}
