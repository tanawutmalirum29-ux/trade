package io.pulsetrade.share;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.media.projection.*;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;

public final class MainActivity extends Activity {
    private static final int WHITE=0xffeff5ff, MUTED=0xffa2b6ce, MINT=0xff28dfbe, INK=0xff090f18;
    private static final int SHARE=10, NOTIFY=11;
    private Session session;
    private TextView status,desc,privacy;
    private Button next,stop;
    private ImageView qr;
    private EditText password;
    private long consentAt;
    private String shown;
    private boolean pending;

    private int dp(int v) { return Math.round(v*getResources().getDisplayMetrics().density); }
    private GradientDrawable panel(int color) {
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(14));
        return bg;
    }
    private void put(LinearLayout box,View v,int margin,int height) {
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-1,height);
        params.topMargin=dp(margin);
        box.addView(v,params);
    }
    private TextView label(LinearLayout box,String value,int size,int color,int margin){
        TextView text=new TextView(this);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        text.setLineSpacing(dp(2),1f);
        put(box,text,margin,-2);
        return text;
    }
    private Button button(LinearLayout box,String value,int bg,int fg) {
        Button b=new Button(this);
        b.setText(value);b.setTextSize(16);b.setTextColor(fg);b.setAllCaps(false);
        b.setTypeface(Typeface.DEFAULT_BOLD);b.setBackground(panel(bg));
        put(box,b,14,dp(56));
        return b;
    }
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        session=(Session)getApplication();
        if (state!=null) consentAt=state.getLong("since");
        ScrollView scroll=new ScrollView(this);
        scroll.setBackgroundColor(INK);
        scroll.setOnApplyWindowInsetsListener((v,insets)->{
            Insets x=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            v.setPadding(x.left,x.top,x.right,x.bottom);return insets;
        });
        LinearLayout wrap=new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        int padding=dp(22);
        wrap.setPadding(padding,padding,padding,padding);
        scroll.addView(wrap);
        label(wrap,"◢  PulseTrade",18,MINT,8).setTypeface(Typeface.DEFAULT_BOLD);
        label(wrap,"แชร์จอ IQ Option",29,WHITE,22).setTypeface(Typeface.DEFAULT_BOLD);
        label(wrap,"Android   →   จอ AI บน iPad",15,MUTED,3);
        LinearLayout card=new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18),dp(18),dp(18),dp(20));
        card.setBackground(panel(0xff111e2c));
        put(wrap,card,22,-2);
        status=label(card,"",17,MINT,0);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        desc=label(card,"",15,WHITE,10);
        password=new EditText(this);
        password.setHint("รหัสผ่านเว็บ PulseTrade");
        password.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setSaveEnabled(false);
        password.setSingleLine(true);password.setTextSize(17);
        password.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        put(card,password,16,dp(55));
        qr=new ImageView(this);
        qr.setContentDescription("QR จับคู่สำหรับจอ AI");
        qr.setScaleType(ImageView.ScaleType.FIT_CENTER);
        put(card,qr,15,dp(280));
        next=button(card,"สร้าง QR",MINT,INK);
        next.setOnClickListener(v->advance());
        stop=button(card,"หยุดแชร์และยกเลิกการจับคู่",0xff36212c,0xffff94a6);
        stop.setOnClickListener(v->session.stop("หยุดการเชื่อมต่อแล้ว"));
        privacy=label(wrap,"",14,MUTED,22);
        label(wrap,"ดูภาพอย่างเดียว  •  ไม่มีสิทธิ์แตะหน้าจอ\nไม่บันทึกภาพลงเครื่องหรือฐานข้อมูล",14,MUTED,12);
        setContentView(scroll);
    }
    @Override protected void onStart(){super.onStart();session.update=this::render;render();}
    @Override protected void onResume(){super.onResume();render();}
    @Override protected void onStop(){session.update=null;super.onStop();}
    @Override protected void onSaveInstanceState(Bundle state){state.putLong("since",consentAt);super.onSaveInstanceState(state);}
    private void render(){
        boolean offline=session.link==null,paired=!offline && session.wire.isPaired();
        boolean active=session.capture!=null;
        status.setText(session.status);
        password.setVisibility(offline?View.VISIBLE:View.GONE);
        stop.setVisibility(offline?View.GONE:View.VISIBLE);
        next.setVisibility(offline || paired&&!active ? View.VISIBLE:View.GONE);
        next.setEnabled(!pending);
        desc.setText(offline?"กรอกรหัสเดียวกับเว็บ PulseTrade เพื่อสร้าง QR ส่วนตัว ห้ามกรอกรหัสบัญชี IQ":
                !paired?"เปิด PulseTrade บน iPad เลือก จอ AI → สแกน QR จอ แล้วสแกนรหัสด้านล่าง":
                active?"กลับไปที่ IQ Option บนมือถือ แล้วกด ดูจอ IQ Option บน iPad":
                "เลือกแชร์แอปเดียว แล้วแตะ IQ Option เท่านั้น อย่าเลือกทั้งหน้าจอ เสร็จแล้วกด ดูจอ IQ Option บน iPad");
        boolean allowed=CaptureService.allowed(this);
        next.setText(offline?"สร้าง QR ส่วนตัว":!allowed?"อนุญาตตรวจแอปด้านหน้า":"เริ่มแชร์ IQ Option");
        privacy.setText(paired?"สิทธิ์เข้าถึงข้อมูลการใช้งานใช้ตรวจว่า IQ Option อยู่ด้านหน้าบนเครื่องนี้เท่านั้น หากสลับแอปหรือล็อกเครื่อง ระบบพักการส่งภาพ":
                "เชื่อมต่อกับ\n"+Link.SITE);
        qr.setVisibility(session.ticket==null?View.GONE:View.VISIBLE);
        if(session.ticket==null){qr.setImageDrawable(null);shown=null;}
        else if(!session.ticket.equals(shown)){
            try{
                shown=session.ticket;
                BitMatrix m=new QRCodeWriter().encode(shown,BarcodeFormat.QR_CODE,720,720);
                Bitmap b=Bitmap.createBitmap(m.getWidth(),m.getHeight(),Bitmap.Config.ARGB_8888);
                int[] row=new int[m.getWidth()];
                for(int y=0;y<m.getHeight();y++){
                    for(int x=0;x<row.length;x++)row[x]=m.get(x,y)?Color.BLACK:Color.WHITE;
                    b.setPixels(row,0,row.length,0,y,row.length,1);
                }
                qr.setImageBitmap(b);
            } catch(Exception e){ session.stop("สร้าง QR ไม่สำเร็จ"); }
        }
    }
    private void advance(){
        if(session.link==null){
            String value=password.getText().toString();
            if(value.trim().length()<6){password.setError("กรอกรหัสเว็บอย่างน้อย 6 ตัว");return;}
            password.setText("");
            session.start(value);
            return;
        }
        if(!session.wire.isPaired())return;
        if(getPackageManager().getLaunchIntentForPackage(CaptureService.IQ)==null){
            session.render("ไม่พบ IQ Option รุ่น com.iqoption บนเครื่องนี้");return;
        }
        if(!CaptureService.allowed(this)){
            Intent settings=new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS,Uri.parse("package:"+getPackageName()));
            try{startActivity(settings);}
            catch(ActivityNotFoundException e){startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));}
            return;
        }
        if(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},NOTIFY);return;
        }
        consent();
    }
    @Override public void onRequestPermissionsResult(int code,String[] names,int[] results){
        super.onRequestPermissionsResult(code,names,results);
        if(code==NOTIFY)consent();
    }
    private void consent(){
        if(session.link==null || pending)return;
        pending=true;
        consentAt=System.currentTimeMillis();
        startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(
                MediaProjectionConfig.createConfigForUserChoice()),SHARE);
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request!=SHARE)return;
        pending=false;
        if(session.link==null)return;
        if(result!=RESULT_OK || data==null){session.render("ยกเลิกการแชร์แล้ว");return;}
        startForegroundService(new Intent(this,CaptureService.class).putExtra("consent",data).putExtra("since",consentAt));
    }
}
