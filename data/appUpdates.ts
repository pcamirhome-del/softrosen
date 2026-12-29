export type UpdateAudience = 'all' | 'admin';

export interface AppUpdateItem {
  id: string;
  text: string;
  audience: UpdateAudience;
}

export interface AppUpdateRelease {
  version: string;
  title: string;
  date: string;
  items: AppUpdateItem[];
}

export const CURRENT_APP_VERSION = 'v 10.1.5';
export const SEEN_APP_VERSION_STORAGE_KEY = 'soft_rose_seen_app_version';

export const APP_UPDATES: AppUpdateRelease[] = [
  {
    version: 'v 10.1.5',
    title: 'تحسينات مساعد الإجازات والحضور والانصراف وأرقام الفروع',
    date: 'تحديث النظام',
    items: [
      {
        id: '10_1_5_update_popup',
        text: 'تفعيل نافذة "يوجد تحديث" المنبثقة عند دخول المستخدم لظهور التعديلات الجديدة مباشرة فور الضغط على "حدث الآن".',
        audience: 'all'
      },
      {
        id: '10_1_5_assistant_toggle',
        text: 'إضافة خيار إظهار أو إخفاء زر مساعد الإجازات (مساعد) داخل الإعدادات العامة للمنصة.',
        audience: 'admin'
      },
      {
        id: '10_1_5_attendance_branches_ui',
        text: 'تحسين ترتيب سجل الحضور الشخصي وشاشة تقارير وتفاصيل الموظف، وتنظيم أرقام الفروع وصلاحياتها على الهاتف.',
        audience: 'all'
      }
    ]
  },
  {
    version: 'v 10.1.4',
    title: 'نظام إشعارات التحديثات وسجل الإصدارات',
    date: 'تحديث النظام',
    items: [
      {
        id: '10_1_4_update_prompt',
        text: 'ظهور رسالة "يوجد تحديث" مع زر "حدث الآن" عند دخول الحساب لتطبيق التعديلات الجديدة مباشرة دون الحاجة لعمل تحديث يدوي للصفحة.',
        audience: 'all'
      },
      {
        id: '10_1_4_updates_tab',
        text: 'إضافة شاشة "التحديثات" في القائمة الجانبية لمتابعة سجل التحديثات المنفصلة للنظام.',
        audience: 'all'
      },
      {
        id: '10_1_4_admin_perms',
        text: 'إتاحة التحكم في إظهار أو إخفاء خانة "التحديثات" من صلاحيات الحسابات في الإعدادات.',
        audience: 'admin'
      }
    ]
  },
  {
    version: 'v 10.1.3',
    title: 'تحسينات السجلات واسترجاع المبيعات وتقارير الإجازات',
    date: 'تحديث السجلات والتقارير',
    items: [
      {
        id: '10_1_3_live_sync',
        text: 'تحديث لحظي وفوري للبيانات على تطبيق الهاتف (PWA) والمتصفح دون الحاجة لإعادة تحميل الصفحة.',
        audience: 'all'
      },
      {
        id: '10_1_3_penalties_leaves',
        text: 'احتساب الإجازات الرسمية والجزاءات بدقة دون المساس برصيد الإجازات السنوي أو العارضة، وربط الإجازات المرضية والامتحانات بالرصيد المختار.',
        audience: 'all'
      },
      {
        id: '10_1_3_deleted_sales',
        text: 'إضافة سلة استرجاع المبيعات المحذوفة داخل سجل المبيعات مع إمكانية الاستعادة الفورية.',
        audience: 'admin'
      },
      {
        id: '10_1_3_target_archive',
        text: 'استرجاع وعرض أرشيف التارجت الشهري الكامل منذ بداية السنة داخل زر تارجت الشهر الحالي.',
        audience: 'admin'
      }
    ]
  },
  {
    version: 'v 10.1.2',
    title: 'تطوير محرك تصدير PDF و Excel وسجل النشاط',
    date: 'تحديث التقارير والأمان',
    items: [
      {
        id: '10_1_2_mobile_ui',
        text: 'تحسين تجربة الاستخدام على الهاتف ومنع التمرير الأفقي وتناسق الأزرار والقوائم.',
        audience: 'all'
      },
      {
        id: '10_1_2_device_hw',
        text: 'تطوير نظام ربط الهواتف بالبصمة العتادية والاستعادة الصامتة لتفادي طلبات الربط المتكررة.',
        audience: 'all'
      },
      {
        id: '10_1_2_pdf_excel_exports',
        text: 'دعم أزرار تصدير تقارير PDF العربية المنسقة وملفات Excel في سجل المبيعات، الحضور والانصراف، رصيد الإجازات، تقارير المنافسين، آراء العملاء، الموظفين، أرقام الفروع، وسجل المنتجات.',
        audience: 'admin'
      },
      {
        id: '10_1_2_activity_log',
        text: 'إضافة نافذة سجل دخول ونشاط الحسابات ومتابعة المتصلين حالياً وتاريخ آخر دخول في الإعدادات.',
        audience: 'admin'
      }
    ]
  },
  {
    version: 'v 10.1.1',
    title: 'الإصدار الأساسي لنظام Soft Rose Modern Trade',
    date: 'الإصدار الأول',
    items: [
      {
        id: '10_1_1_sales_inventory',
        text: 'تسجيل المبيعات اليومية، أسعار المنافسين، آراء وشكاوى العملاء، والحضور والانصراف مع دعم طابور الأوفلاين.',
        audience: 'all'
      },
      {
        id: '10_1_1_leave_branches',
        text: 'تسجيل الإجازات ومتابعة رصيد الإجازات والاطلاع على أرقام الفروع وسجل المنتجات.',
        audience: 'all'
      },
      {
        id: '10_1_1_admin_controls',
        text: 'أدوات الإدارة لإعدادات النظام، إدارة الأسواق والشركات والمنتجات، توزيع التارجت والنسخ الاحتياطي.',
        audience: 'admin'
      }
    ]
  }
];
