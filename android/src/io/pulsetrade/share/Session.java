package io.pulsetrade.share;

import android.app.Application;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

public class Session extends Application implements PhoneWire.Source {
    private final Handler ui = new Handler(Looper.getMainLooper());
    Link link;
    PhoneWire wire;
    String ticket;
    String status = "พร้อมจับคู่กับ iPad";
    Runnable update;
    volatile CaptureService capture;

    void render(String message) {
        status = message;
        if (update != null) update.run();
    }

    void start(String password) {
        if (link != null) return;
        PhoneWire current = wire = new PhoneWire(this);
        link = new Link(current, new Link.Listener() {
            @Override public void ready(String code) {
                ui.post(() -> {
                    if (wire != current) return;
                    ticket = code;
                    render("สแกน QR ในจอ AI ภายใน 2 นาที");
                    ui.postDelayed(() -> {
                        if (wire == current && !current.isPaired()) stop("QR หมดอายุ กรุณาสร้างใหม่");
                    },120000);
                });
            }
            @Override public void ended(String message) {
                ui.post(() -> { if (wire == current) stop(message); });
            }
        });
        render("กำลังเชื่อมต่อ PulseTrade…");
        link.connect(password);
    }
    @Override public void paired() {
        ui.post(() -> {
            if (wire == null || !wire.isPaired()) return;
            ticket = null;
            render("จับคู่สำเร็จ · กดเริ่มแชร์ แล้วเลือก IQ Option");
        });
    }
    @Override public byte[] frame() {
        CaptureService active = capture;
        return active == null ? null : active.frame();
    }
    void stop(String message) {
        Link prior = link;
        link = null;
        wire = null;
        ticket = null;
        if (prior != null) prior.end(message);
        if (capture != null) stopService(new Intent(this,CaptureService.class));
        render(message);
    }
}
