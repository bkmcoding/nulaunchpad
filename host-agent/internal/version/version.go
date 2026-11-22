// Package version is the single source of truth for the agent's version
// string and the User-Agent every outbound request sends.
package version

const (
	AgentVersion = "0.6.0"
	UserAgent    = "nulaunchpad-agent/" + AgentVersion
)
