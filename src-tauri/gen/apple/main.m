// Tauri exports this entry point from the Rust static library.
extern void start_app(void);

int main(void) {
    start_app();
    return 0;
}
