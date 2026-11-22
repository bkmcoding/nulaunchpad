package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:0", "HTTP listen address")
	loadDelay := flag.Duration("load-delay", 30*time.Second, "delay before answering a model load")
	flag.Parse()

	http.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"state":"ok"}`)
	})

	http.HandleFunc("/api/v0/models", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"data":[]}`)
	})

	http.HandleFunc("/api/v1/models/load", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		select {
		case <-time.After(*loadDelay):
		case <-r.Context().Done():
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"instance_id":"smoke-delayed-model","status":"loaded"}`)
	})

	log.Printf("dummy health server listening on %s (load delay %s)", *addr, *loadDelay)
	log.Fatal(http.ListenAndServe(*addr, nil))
}
