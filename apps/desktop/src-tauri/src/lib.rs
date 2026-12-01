mod desktop_api;

pub fn run() {
    let desktop_api = desktop_api::DesktopApi::new().expect("cannot initialize desktop API");
    let desktop_init = desktop_api.initialization_script();
    tauri::Builder::default()
        .manage(desktop_api)
        .invoke_handler(tauri::generate_handler![desktop_api::desktop_api_request])
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("axis-desktop-api")
                .js_init_script(desktop_init)
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Keep the authenticated notification client alive until explicit Quit.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            use tauri::Manager;
            use tauri::menu::{Menu, MenuItem};
            use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

            let win = app.get_webview_window("main").expect("main window");
            let open = MenuItem::with_id(app, "axis-open", "打开 Axis", true, None::<&str>)?;
            let notifications = MenuItem::with_id(app, "axis-notifications", "通知中心", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "axis-quit", "退出 Axis", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &notifications, &quit])?;
            if let Some(tray) = app.tray_by_id("axis-tray") {
                tray.set_menu(Some(menu))?;
                tray.set_show_menu_on_left_click(true)?;
            }
            app.on_menu_event(|app, event| {
                match event.id().as_ref() {
                    "axis-quit" => app.exit(0),
                    "axis-open" | "axis-notifications" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                            if event.id().as_ref() == "axis-notifications" {
                                let _ = window.eval("window.dispatchEvent(new CustomEvent('axis:open-notifications'))");
                            }
                        }
                    }
                    _ => {}
                }
            });
            // ⌥Space 呼出 Quick Capture:聚焦窗口并向页面发事件(web 侧监听 axis:quick-capture)
            let w = win.clone();
            app.global_shortcut().on_shortcut(
                "Alt+Space",
                move |_app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let _ = w.show();
                        let _ = w.set_focus();
                        let _ = w.eval("window.dispatchEvent(new CustomEvent('axis:quick-capture'))");
                    }
                },
            )?;

            // 菜单栏 tooltip
            win.set_title("Axis").ok();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building axis")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                use tauri::Manager;
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        });
}
