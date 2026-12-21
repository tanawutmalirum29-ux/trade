package io.pulsetrade.share;

import android.app.*;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.*;
import android.os.*;
import android.view.WindowManager;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** User-approved projection. No accessibility service, audio or input injection. */
public final class CaptureService extends Service {
    static final String IQ = "com.iqoption";
    private static final String STOP = "io.pulsetrade.share.STOP";
    private static final String CHANNEL = "screen";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final HandlerThread worker = new HandlerThread("PulseFrames");
    private Handler images;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private Session session;
    private volatile boolean visible = true, stopped;
    private long since;
    private boolean iqActive;
    private int width,height,density;
    private static final class Request {
        final CountDownLatch done = new CountDownLatch(1);
        volatile byte[] result;
    }
    private volatile Request requested;
    private final Runnable idle = () -> { if (display != null) display.setSurface(null); };

    static boolean allowed(Context context) {
        return context.getSystemService(AppOpsManager.class).unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,android.os.Process.myUid(),context.getPackageName())
                == AppOpsManager.MODE_ALLOWED;
    }
    // MediaProjection leaves app selection to Android. Additionally fail closed
    // on lock, permission loss, switching apps or loss of the selected window.
    private boolean foreground() {
        if (stopped || !visible || !allowed(this) || getSystemService(KeyguardManager.class).isKeyguardLocked()
                || !getSystemService(PowerManager.class).isInteractive()) return false;
        long now = System.currentTimeMillis();
        if (now < since) return false;
        UsageEvents events = getSystemService(UsageStatsManager.class).queryEvents(since,now);
        if(events == null) return false;
        UsageEvents.Event event = new UsageEvents.Event();
        while(events.hasNextEvent()) {
            events.getNextEvent(event);
            boolean iq = IQ.equals(event.getPackageName());
            if(event.getEventType()==UsageEvents.Event.ACTIVITY_RESUMED) iqActive=iq;
            else if(iq && event.getEventType()==UsageEvents.Event.ACTIVITY_PAUSED) iqActive=false;
        }
        since = now;
        return iqActive;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        session = (Session)getApplication();
        worker.start();
        images = new Handler(worker.getLooper());
    }

    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        if(intent==null || STOP.equals(intent.getAction()) || session.wire==null || !session.wire.isPaired()){
            stopSelf(); return START_NOT_STICKY;
        }
        if(projection!=null)return START_NOT_STICKY;
        try {
            NotificationManager notifications = getSystemService(NotificationManager.class);
            notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"แชร์จอ IQ",NotificationManager.IMPORTANCE_LOW));
            PendingIntent halt = PendingIntent.getService(this,0,new Intent(this,CaptureService.class).setAction(STOP),
                    PendingIntent.FLAG_IMMUTABLE);
            PendingIntent open = PendingIntent.getActivity(this,1,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
            Notification n = new Notification.Builder(this,CHANNEL).setSmallIcon(R.drawable.pulse)
                    .setContentTitle("Pulse IQ Share").setContentText("กำลังแชร์หน้าต่าง IQ Option แบบดูอย่างเดียว")
                    .setContentIntent(open).setOngoing(true)
                    .addAction(new Notification.Action.Builder(null,"หยุดแชร์",halt).build()).build();
            startForeground(5,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            Intent consent = intent.getParcelableExtra("consent",Intent.class);
            projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK,consent);
            projection.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { visible=false; stopSelf(); }
                @Override public void onCapturedContentVisibilityChanged(boolean shown) { visible=shown; }
                @Override public void onCapturedContentResize(int w,int h) {
                    if(!stopped && display!=null && w>0 && h>0) {
                        try { resize(w,h); } catch(RuntimeException e) { stopSelf(); }
                    }
                }
            },main);
            since = intent.getLongExtra("since",System.currentTimeMillis());
            density = getResources().getDisplayMetrics().densityDpi;
            Rect bounds = getSystemService(WindowManager.class).getMaximumWindowMetrics().getBounds();
            resize(bounds.width(),bounds.height());
            display = projection.createVirtualDisplay("Pulse IQ Share",width,height,density,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,reader.getSurface(),null,main);
            if (display==null) throw new IllegalStateException();
            session.capture=this;
            session.render("กำลังแชร์ · เปิด IQ Option ไว้ด้านหน้า");
            main.postDelayed(idle,4500);
        } catch(RuntimeException e) {
            session.stop("เริ่มแชร์ไม่ได้ กรุณาอนุญาตการแชร์แอปอีกครั้ง");
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void resize(int w,int h) {
        float scale=Math.min(1f,960f/Math.max(w,h));
        int a=Math.max(1,Math.round(w*scale)),b=Math.max(1,Math.round(h*scale));
        if (a==width && b==height) return;
        width=a; height=b;
        ImageReader prior=reader;
        reader=ImageReader.newInstance(width,height,PixelFormat.RGBA_8888,3);
        reader.setOnImageAvailableListener(this::onImage,images);
        if(display!=null) {
            display.resize(width,height,density);
            display.setSurface(reader.getSurface());
        }
        if(prior!=null)images.post(prior::close);
    }

    // Only encode a new frame when the paired iPad requests one.
    byte[] frame() {
        if(stopped || !visible)return null;
        Request req=new Request();
        main.post(()->{
            if(stopped || display==null || !visible) { req.done.countDown(); return; }
            try{
                main.removeCallbacks(idle);
                display.setSurface(reader.getSurface());
                requested=req;
                main.postDelayed(idle,4500);
            }catch(RuntimeException e){req.done.countDown();stopSelf();}
        });
        try { if(!req.done.await(850,TimeUnit.MILLISECONDS))return null; }
        catch(InterruptedException e){Thread.currentThread().interrupt();return null;}
        finally { if(requested==req)requested=null; }
        return visible&&!stopped?req.result:null;
    }

    private void onImage(ImageReader source) {
        Request req=requested;
        try(Image image=source.acquireLatestImage()) {
            if (image==null || req==null || source!=reader) return;
            requested=null;
            try {
                if(!foreground())return;
                Image.Plane plane=image.getPlanes()[0];
                int w=image.getWidth(),h=image.getHeight();
                if (plane.getPixelStride()!=4 || w>960 || h>960) return;
                ByteBuffer buffer=plane.getBuffer(),pixels=ByteBuffer.allocate(w*h*4);
                for(int y=0;y<h;y++){
                    int offset=y*plane.getRowStride();
                    buffer.limit(offset+w*4).position(offset);
                    pixels.put(buffer);
                }
                pixels.flip();
                Bitmap bmp=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
                try{
                    bmp.copyPixelsFromBuffer(pixels);
                    boolean content=false;
                    for(int y=0;y<h&&!content;y+=12)for(int x=0;x<w;x+=12)
                        if((bmp.getPixel(x,y)&0xffffff)!=0){content=true;break;}
                    if(!content)return;
                    ByteArrayOutputStream out=new ByteArrayOutputStream();
                    if(bmp.compress(Bitmap.CompressFormat.JPEG,78,out)&&foreground())req.result=out.toByteArray();
                }finally{bmp.recycle();}
            }finally{req.done.countDown();}
        }catch(RuntimeException ignored){ /* discard released or protected buffers */ }
    }

    @Override public void onDestroy(){
        stopped=true;
        main.removeCallbacksAndMessages(null);
        if(display!=null)display.release();
        if(reader!=null)images.post(reader::close);
        if(projection!=null)projection.stop();
        worker.quitSafely();
        if(session.capture==this) {
            session.capture=null;
            session.stop("หยุดแชร์แล้ว");
        }
        super.onDestroy();
    }
}
