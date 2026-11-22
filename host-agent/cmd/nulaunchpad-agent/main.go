package main

import (
	"context"
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/api"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/audit"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/launchd"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/operations"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/replay"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/selfcheck"
)

func main() {
	configPath := flag.String("config", "", "absolute path to the agent TOML configuration")
	validateConfig := flag.Bool("validate-config", false, "validate the configuration, key files, TLS pair, and launchd targets, then exit")
	verifyHost := flag.Bool("verify-host", false, "make a signed GET /v1/host to the configured listener, then exit")
	verifyURL := flag.String("verify-url", "", "base URL for -verify-host (default: https://<listen>)")
	verifyCA := flag.String("verify-ca", "", "additional CA bundle for -verify-host")
	flag.Parse()

	if *configPath == "" {
		log.Fatal("nulaunchpad-agent: -config is required")
	}

	if *validateConfig || *verifyHost {
		if *validateConfig && *verifyHost {
			log.Fatal("nulaunchpad-agent: -validate-config and -verify-host cannot be combined")
		}

		cfg, keys, err := selfcheck.Load(*configPath)
		if err != nil {
			log.Fatalf("nulaunchpad-agent: %v", err)
		}
		if *validateConfig {
			fmt.Println("configuration OK")
			return
		}

		host, err := selfcheck.VerifyHost(context.Background(), cfg, keys, *verifyURL, *verifyCA)
		if err != nil {
			log.Fatalf("nulaunchpad-agent: signed /v1/host verification failed: %v", err)
		}
		fmt.Printf("signed /v1/host OK (agent %s)\n", host.AgentVersion)
		return
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("nulaunchpad-agent: invalid configuration: %v", err)
	}

	keys, err := config.LoadKeys(cfg)
	if err != nil {
		log.Fatalf("nulaunchpad-agent: invalid keys: %v", err)
	}

	nonceStore, err := replay.Open(cfg.NonceFile)
	if err != nil {
		log.Fatalf("nulaunchpad-agent: nonce store: %v", err)
	}
	defer nonceStore.Close()

	auditor, err := audit.Open(cfg.AuditFile)
	if err != nil {
		log.Fatalf("nulaunchpad-agent: audit log: %v", err)
	}
	defer auditor.Close()

	var store *operations.Store
	var pending []operations.Operation
	if cfg.OperationFile != "" {
		store, pending, err = operations.Open(cfg.OperationFile)
		if err != nil {
			log.Fatalf("nulaunchpad-agent: operation store: %v", err)
		}
	}

	for _, service := range cfg.Services {
		if service.HasAction("start") || service.HasAction("stop") {
			if err := launchd.ValidateTarget(os.Getuid(), homeDirectory(), service.Label, service.Plist); err != nil {
				log.Fatalf("nulaunchpad-agent: control target %q is invalid: %v", service.ID, err)
			}
		}
	}

	server := api.New(cfg, config.KeySecrets(keys), nonceStore, auditor)
	server.Operations = store
	server.Launchd = launchd.Provider{
		UID:    os.Getuid(),
		Runner: launchd.ExecRunner{UID: os.Getuid()},
	}
	server.RecoverPending(pending)
	if store != nil {
		server.AuditRecovered(store.Recovered())
	}

	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 * 1024,
		TLSConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
	}

	shutdown := make(chan os.Signal, 1)
	signal.Notify(shutdown, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-shutdown
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
		server.Shutdown()
	}()

	log.Printf("nulaunchpad-agent: listening on %s", cfg.Listen)
	if err := httpServer.ListenAndServeTLS(cfg.TLSCertFile, cfg.TLSKeyFile); err != nil && err != http.ErrServerClosed {
		log.Fatalf("nulaunchpad-agent: serve: %v", err)
	}
}

func homeDirectory() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}

	return home
}
