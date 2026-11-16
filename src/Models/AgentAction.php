<?php

namespace NuLaunchpad\Models;

use Illuminate\Database\Eloquent\Model;

class AgentAction extends Model
{
    public const STATE_REQUESTED = 'requested';
    public const STATE_ACCEPTED = 'accepted';
    public const STATE_SUCCEEDED = 'succeeded';
    public const STATE_FAILED = 'failed';
    public const STATE_NOOP = 'noop';
    public const STATE_UNKNOWN = 'unknown';

    public const TERMINAL_STATES = [
        self::STATE_SUCCEEDED,
        self::STATE_FAILED,
        self::STATE_NOOP,
        self::STATE_UNKNOWN,
    ];

    protected $table = 'ext_nulaunchpad_agent_actions';

    protected $fillable = [
        'public_id',
        'user_id',
        'catalog_service_id',
        'agent_service_id',
        'action',
        'agent_key_id',
        'idempotency_key',
        'request_id',
        'claim_token',
        'claim_expires_at',
        'dispatch_started_at',
        'agent_operation_id',
        'state',
        'http_status',
        'error_code',
        'message',
        'acknowledged_at',
        'acknowledged_by',
        'finished_at',
    ];

    protected $casts = [
        'user_id' => 'integer',
        'catalog_service_id' => 'integer',
        'claim_expires_at' => 'datetime',
        'dispatch_started_at' => 'datetime',
        'acknowledged_at' => 'datetime',
        'acknowledged_by' => 'integer',
        'finished_at' => 'datetime',
    ];

    public function isTerminal(): bool
    {
        return in_array($this->state, self::TERMINAL_STATES, true);
    }

    public function isActive(): bool
    {
        return in_array($this->state, [self::STATE_REQUESTED, self::STATE_ACCEPTED], true);
    }
}
