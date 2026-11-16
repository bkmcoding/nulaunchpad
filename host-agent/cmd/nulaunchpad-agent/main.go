package main

import (
	"context"
	"crypto/tls"
	"flag"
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
)

func main() {
	configPath := flag.String("config", "", "absolute path to the agent TOML configuration")
	flag.Parse()

	if *configPath == "" {
		log.Fatal("nulaunchpad-agent: -config is required")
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
